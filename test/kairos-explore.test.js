'use strict';
// src/gc/kairos/explore.js: the exploration corpus (README §2, source "explore"). Small, offline runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const X = require('../src/gc/kairos/explore');
const A = require('../src/gc/agent');

const README_SIGNALS = ['s_asks_price', 's_asks_discount', 's_states_budget', 's_asks_how_to_buy', 's_asks_logistics',
  's_objection_travel', 's_objection_value', 's_objection_time', 's_objection_trust', 's_objection_other',
  's_yes_unconditional', 's_yes_conditional', 's_defers', 's_wants_channel', 's_ack', 's_no', 's_stop'];
const STATE = ['n_turn', 'turns_left', 'n_misses', 'n_objections_raised', 'n_objections_answered', 'quote_open', 'terms_presented', 'asked',
  'budget_known', 'budget_ge_price', 'ch_voice', 'ch_whatsapp', 'ch_email', 'seg_founder', 'seg_investor', 'seg_student', 'seg_operator'];
const NEXT = ['yes', 'yes_if', 'question', 'objection', 'later', 'ack', 'no', 'stop', 'silent', 'bye'];
const OUTCOMES = ['ordered', 'pending_approval', 'follow_up', 'opted_out', 'not_interested', 'error'];
const local = { source: 'local', readSignalsSync: X.localReadSignalsSync };

test('the local signal reader has exactly the README names and reads the engine lines', () => {
  assert.deepEqual(X.SIGNAL_NAMES, README_SIGNALS);
  assert.equal(X.readSignalsSync, X.localReadSignalsSync);
  const r = t => X.localReadSignalsSync(t);
  assert.deepEqual(Object.keys(r('')), README_SIGNALS);
  assert.equal(r('That price works. Yes, I would like to buy it, let us proceed.').s_yes_unconditional, 1);
  assert.equal(r('Yes if you can confirm the hotel is included.').s_yes_conditional, 1);
  assert.equal(r('Yes if you can confirm the hotel is included.').s_yes_unconditional, 0);
  assert.equal(r('Fiyat ne kadar? Bir indirim var mı?').s_asks_price, 1);
  assert.equal(r('Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.').s_objection_travel, 1);
  assert.equal(r('Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.').s_stop, 1);
  assert.equal(r('Şu an ilgilenmiyorum, teşekkürler.').s_no, 1);
  assert.equal(r('Lütfen ayrıntıları e-posta ile gönderin.').s_wants_channel, 1);
  assert.equal(X.loadSignalReader(path.join(os.tmpdir(), 'no-such-signals.js')).source, 'local');
});

test('engine labels map to README customer_next', () => {
  const E = (label, text = 'x', extra = {}) => X.customerNextOf({ label, text, ...extra });
  assert.equal(E('yes'), 'yes'); assert.equal(E('early_yes'), 'yes'); assert.equal(E('cond_yes'), 'yes_if');
  assert.equal(E('stop'), 'stop'); assert.equal(E('no'), 'no'); assert.equal(E('bye'), 'bye'); assert.equal(E('request'), 'later');
  assert.equal(X.customerNextOf({ label: 'silence', text: null }), 'silent'); assert.equal(X.customerNextOf(null), 'silent');
  assert.equal(E('script', 'Bu cevap işime yaradı. Fiyat ne kadar? Bir indirim var mı?'), 'question');
  assert.equal(E('script', 'Tekrar edeyim: Uçak ve otel maliyetini hâlâ bilmiyorum; bu yolculuk bana ne kazandırır?'), 'objection');
  assert.equal(X.twinStageOf(null), 'opening');
  assert.equal(X.twinStageOf({ label: 'script', text: 'Fiyat ne kadar? Bir indirim var mı?' }), 'price');
  assert.equal(X.twinStageOf({ label: 'stop', devKind: 'stop_all' }), 'deviation:stop_all');
});

test('exploreOne: README §2 rows, frozen features, legal moves, labels, deterministic per seed', async () => {
  let rows = 0, asks = 0, yes = 0, explored = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const a = await X.exploreOne(seed, { eps: 0.5, reader: local });
    const b = await X.exploreOne(seed, { eps: 0.5, reader: local });
    assert.deepEqual(a.rows, b.rows, `seed ${seed} is deterministic`);
    for (const { row, kept } of a.rows) {
      assert.equal(kept, true);
      rows++;
      for (const k of ['v', 'source', 'conv_id', 'persona_id', 'lead_id', 'seed', 'turn', 'features', 'legal_moves', 'move', 'customer_next', 'asked_now', 'yes_now', 'outcome', 'split_key'])
        assert.ok(k in row, k);
      assert.equal(row.v, 1); assert.equal(row.source, 'explore'); assert.equal(row.seed, seed);
      assert.deepEqual(Object.keys(row.features), [...README_SIGNALS, ...STATE]);
      for (const v of Object.values(row.features)) assert.ok(Number.isFinite(v));
      assert.ok(row.legal_moves.length >= 1 && row.legal_moves.every(m => A.MOVES.includes(m)));
      assert.ok(row.legal_moves.includes(row.chosen ?? row.move), 'the explored move is legal');
      assert.ok(row.legal_moves.includes(row.legacy_move), 'the legacy move is legal');
      if (row.chosen) assert.equal(row.move, 'answer'); // a quote the server could not give
      assert.ok(NEXT.includes(row.customer_next), row.customer_next);
      assert.ok(OUTCOMES.includes(row.outcome), row.outcome);
      assert.equal(row.yes_now, row.asked_now && row.customer_next === 'yes');
      assert.match(row.split_key, /^fam_\d{1,2}(\+\w+)?$/);
      assert.equal(row.split_key.split('+')[0], `fam_${Number(row.persona_id.slice(-4)) % 20}`);
      assert.ok(row.p_move > 0 && row.p_move <= 1);
      if (row.asked_now) asks++;
      if (row.yes_now) yes++;
      if (row.explored) explored++;
    }
  }
  assert.ok(rows > 20 && asks > 5 && yes > 0 && explored > 5 && explored < rows, JSON.stringify({ rows, asks, yes, explored }));
});

test('ε = 0 replays the legacy policy; ε = 1 explores every decision', async () => {
  for (let seed = 21; seed <= 26; seed++) {
    for (const { row } of (await X.exploreOne(seed, { eps: 0, reader: local })).rows) {
      assert.equal(row.explored, false); assert.equal(row.chosen ?? row.move, row.legacy_move); assert.equal(row.p_move, 1);
    }
    for (const { row } of (await X.exploreOne(seed, { eps: 1, reader: local })).rows) {
      assert.equal(row.explored, true); assert.equal(row.p_move, Math.round((1 / row.legal_moves.length) * 1e6) / 1e6);
    }
  }
});

test('keep-nonask samples only rows without an ask, with an inverse weight', async () => {
  let dropped = 0, kept = 0, asks = 0;
  for (let seed = 31; seed <= 40; seed++) {
    for (const { row, kept: k } of (await X.exploreOne(seed, { eps: 0.5, reader: local, keepNonAsk: 0.25 })).rows) {
      if (row.asked_now) { asks++; assert.equal(k, true); assert.equal(row.w, undefined); continue; }
      if (k) { kept++; assert.equal(row.w, 4); } else dropped++;
    }
  }
  assert.ok(asks > 0 && kept > 0 && dropped > kept, JSON.stringify({ asks, kept, dropped }));
});

test('CLI: worker threads write the same file whatever the number of workers, plus a summary', { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-explore-'));
  const { execFileSync } = require('node:child_process');
  const run = (workers, out) => execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'gc', 'kairos', 'explore.js'),
    '--count', '16', '--eps', '0.5', '--seed', '7', '--out', out, '--workers', String(workers), '--chunk', '5', '--signals', path.join(dir, 'none.js'), '--quiet'], { encoding: 'utf8' });
  const a = path.join(dir, 'a.jsonl'), b = path.join(dir, 'b.jsonl');
  run(1, a); run(3, b);
  const A1 = fs.readFileSync(a, 'utf8'), B1 = fs.readFileSync(b, 'utf8');
  assert.equal(A1, B1);
  const rows = A1.trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual([...new Set(rows.map(r => r.seed))], Array.from({ length: 16 }, (_, k) => 7 + k).filter(s => rows.some(r => r.seed === s)));
  const sum = JSON.parse(fs.readFileSync(path.join(dir, 'a.summary.json'), 'utf8'));
  assert.equal(sum.conversations, 16);
  assert.equal(sum.rows_written, rows.length);
  assert.equal(sum.asks, rows.filter(r => r.asked_now).length);
  assert.equal(sum.signal_reader, 'local');
  assert.equal(sum.n_errors, 0);
  assert.ok(sum.share_multi_legal > 0 && sum.share_multi_legal <= 1);
  assert.equal(sum.label, 'simulated on local twin');
  fs.rmSync(dir, { recursive: true, force: true });
});
