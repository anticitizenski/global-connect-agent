'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const T = require('../src/gc/minion/twin-model');
const X = require('./minion-twin-fixtures');

const LI = Object.fromEntries(T.LABELS.map((l, i) => [l, i]));

test('stage and state are derived from the frozen features', () => {
  assert.equal(T.stageOf({ n_turn: 1 }), 'opening');
  assert.equal(T.stageOf({ n_turn: 3 }), 'question');
  assert.equal(T.stageOf({ n_turn: 3, s_objection_travel: 0.9 }), 'objection');
  assert.equal(T.stageOf({ n_turn: 3, n_objections_raised: 2, n_objections_answered: 1 }), 'objection');
  assert.equal(T.stageOf({ n_turn: 3, quote_open: 1, s_objection_value: 1 }), 'price');
  assert.equal(T.stageOf({ quote_open: 1, terms_presented: 1, asked: 1 }), 'after_ask');
  const s = T.stateOf({ n_turn: 4, n_misses: 5, quote_open: 1 });
  assert.equal(s.n_misses, 2, 'misses are capped at 2');
  assert.deepEqual(T.parseKey(T.keyOf(s)), s);
});

test('the twin recovers a known transition table', () => {
  // One customer type whose reply depends only on the move.
  const table = (s, m) => (m === 'answer' ? { question: 0.5, ack: 0.3, no: 0.2 } : m === 'discover' ? { ack: 0.7, bye: 0.3 } : { yes: 0.6, later: 0.4 });
  const rows = X.genRows([{ type: table, families: 6, convs: 400 }], { seed: 11 });
  const twin = T.fitTwin(rows);
  const s = { stage: 'opening', n_misses: 0, quote_open: 0, terms_presented: 0, asked: 0 };
  assert.ok(T.cellCount(twin, s, 'answer') > 300, 'the opening × answer cell is well populated');
  const p = T.cellProbs(twin, s, 'answer');
  for (const [l, want] of Object.entries({ question: 0.5, ack: 0.3, no: 0.2 })) assert.ok(Math.abs(p[LI[l]] - want) < 0.05, `${l}: ${p[LI[l]]} vs ${want}`);
  const pd = T.cellProbs(twin, s, 'discover');
  assert.ok(Math.abs(pd[LI.ack] - 0.7) < 0.06, `discover ack ${pd[LI.ack]}`);
  // Learned next state: an unanswered question after "discover" stays out of the price stage.
  const st = T.nextState(twin, s, 'answer', 'question', 0.3);
  assert.equal(st.stage, 'question');
  assert.equal(st.quote_open, 0);
});

test('an unseen cell is uncertain, not impossible', () => {
  const rows = X.genRows([{ type: 'buyer', families: 2, convs: 50 }]);
  const twin = T.fitTwin(rows);
  const unseen = { stage: 'objection', n_misses: 2, quote_open: 0, terms_presented: 0, asked: 0 };
  assert.equal(T.cellCount(twin, unseen, 'end'), 0);
  const p = T.cellProbs(twin, unseen, 'end');
  for (const x of p) assert.ok(x > 0, 'every label keeps some mass');
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  // And never a certainty: the most likely label stays well below 1.
  assert.ok(Math.max(...p) < 0.6);
});

test('step is seeded and only returns known labels and states', () => {
  const twin = T.fitTwin(X.genRows(X.MIX));
  const s = { stage: 'question', n_misses: 0, quote_open: 1, terms_presented: 0, asked: 0 };
  const run = seed => { const rng = X.mulberry32(seed); return Array.from({ length: 20 }, () => T.step(twin, s, 'answer', rng)); };
  assert.deepEqual(run(5), run(5));
  for (const r of run(9)) { assert.ok(T.LABELS.includes(r.customer_next)); assert.ok(T.STAGES.includes(r.state.stage)); }
});

test('customer types are clustered from behaviour and weighed by Bayes', () => {
  const twin = T.fitTwin(X.genRows(X.MIX));
  const labels = twin.hypotheses.map(h => h.label);
  assert.ok(twin.hypotheses.length >= 4 && twin.hypotheses.length <= 6, `${labels}`);
  assert.equal(new Set(labels).size, labels.length, 'labels are unique');
  for (const want of ['opt-out', 'leaver', 'hesitant deferrer']) assert.ok(labels.includes(want), `${want} in ${labels}`);
  const prior = T.hypotheses(twin, []);
  assert.ok(Math.abs(prior.reduce((a, h) => a + h.weight, 0) - 1) < 1e-3);
  const s = { stage: 'question', n_misses: 0, quote_open: 0, terms_presented: 0, asked: 0 };
  const post = T.hypotheses(twin, [{ state: s, move: 'answer', label: 'stop' }]);
  const top = post.slice().sort((a, b) => b.weight - a.weight)[0];
  assert.equal(top.label, 'opt-out');
  const post2 = T.hypotheses(twin, [{ state: s, move: 'answer', label: 'later' }, { state: s, move: 'discover', label: 'yes_if' }]);
  assert.equal(post2.slice().sort((a, b) => b.weight - a.weight)[0].label, 'hesitant deferrer');
  // No clusters: one average type.
  assert.deepEqual(T.hypotheses({ hypotheses: [] }, []), [{ id: 'h1', label: 'average customer', weight: 1 }]);
});

test('fitTwin reports a hold-out by family: cell and type mixture beat the label-frequency baseline', () => {
  const twin = T.fitTwin(X.genRows(X.MIX));
  assert.ok(twin.metrics.holdout_rows > 0);
  assert.ok(twin.metrics.logloss_types < twin.metrics.logloss_baseline, JSON.stringify(twin.metrics));
  assert.ok(twin.metrics.logloss_cell < twin.metrics.logloss_baseline, JSON.stringify(twin.metrics));
  assert.equal(twin.trained_on.families, 16);
  assert.ok(twin.label_signals.question.s_asks_how_to_buy > 0.9, 'label → signal effect is learned from the next row');
});

test('typical lines: corpus text wins, engine lines otherwise', () => {
  const twin = T.fitTwin(X.genRows([{ type: 'buyer', families: 2, convs: 20 }]));
  assert.match(T.lineFor(twin, 'stop').tr, /iletişime geçmeyin/);
  assert.match(T.lineFor(twin, 'question', 'objection', 1).tr, /^Galiba sorumu kaçırdınız/);
  const rows = X.genRows([{ type: 'leaver', families: 2, convs: 20 }]).map(r => ({ ...r, customer_next_text: r.customer_next === 'no' ? 'Şimdilik ilgilenmiyorum.' : null }));
  assert.equal(T.lineFor(T.fitTwin(rows), 'no').tr, 'Şimdilik ilgilenmiyorum.');
});

test('CLI fits a corpus glob and writes a loadable twin.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minion-twin-'));
  const rows = X.genRows(X.MIX);
  fs.writeFileSync(path.join(dir, 'explore-a.jsonl'), rows.slice(0, 600).map(r => JSON.stringify(r)).join('\n'));
  fs.writeFileSync(path.join(dir, 'explore-b.jsonl'), `${rows.slice(600).map(r => JSON.stringify(r)).join('\n')}\n{torn`);
  const out = path.join(dir, 'twin.json');
  execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'gc', 'minion', 'twin-model.js'), '--corpus', path.join(dir, 'explore-*.jsonl'), '--out', out], { stdio: 'pipe' });
  const twin = T.loadTwin(out);
  assert.equal(twin.trained_on.rows, rows.length);
  assert.deepEqual(twin.trained_on.files, ['explore-a.jsonl', 'explore-b.jsonl']);
  assert.throws(() => T.loadTwin(path.join(dir, 'explore-a.jsonl')));
});
