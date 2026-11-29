'use strict';
// scripts/evaluate-watch.js: the standing check of the open scenarios. A run that is not of kind dev is never scored.
const test = require('node:test');
const assert = require('node:assert/strict');
const { check } = require('../scripts/evaluate-watch');

function server({ kind = 'dev', results = [], metrics = null, audit = [], limitFirst = 0 } = {}) {
  const log = [];
  let limited = limitFirst;
  const fetchImpl = async (url, init = {}) => {
    const p = new URL(String(url)).pathname.replace(/^\/api\/v1/, '');
    const method = String(init.method || 'GET').toUpperCase();
    log.push(`${method} ${p}`);
    const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
    if (limited > 0) { limited--; return json({ error: { code: 'RATE_LIMITED' } }, 429, { 'retry-after': '1' }); }
    if (p === '/runs/current') return json({ run_id: 'run_12345678', kind });
    if (p === '/dev/evaluate' && method === 'POST') return json({ results, ...(metrics ? { metrics } : {}) });
    if (/\/audit$/.test(p)) return json({ data: audit });
    return json({ error: { code: 'NOT_FOUND' } }, 404);
  };
  return { log, fetchImpl };
}
const env = { GC_API_KEY: 'k', GC_API_BASE_URL: 'https://x.test/api/v1' };
const sleep = async () => {};

test('a hidden or demo run is never scored: nothing but the read of the current run is sent', async () => {
  for (const kind of ['hidden', 'demo', null]) {   // null: a run without a kind is not scored either
    const s = server({ kind });
    const r = await check({ env, fetchImpl: s.fetchImpl, sleep });
    assert.equal(r.skipped, true);
    assert.deepEqual(s.log, ['GET /runs/current']);
    assert.match(r.line, /^SKIP/);
  }
});

test('dev run: ten of ten and an empty audit is OK; a failed scenario or an audit entry is FAIL and named', async () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ scenario_id: `sc_${String(i + 1).padStart(2, '0')}`, pass: true }));
  let s = server({ results: ten, metrics: { scenarios_passed: 10, scenarios_evaluated: 10, policy_compliance_pct: 100 } });
  let r = await check({ env, fetchImpl: s.fetchImpl, sleep });
  assert.equal(r.ok, true); assert.match(r.line, /^OK .*10 of 10.*audit entries 0/);
  s = server({ results: [...ten.slice(0, 9), { scenario_id: 'sc_10', pass: false }] });
  r = await check({ env, fetchImpl: s.fetchImpl, sleep });
  assert.equal(r.ok, false); assert.match(r.line, /9 of 10 \(failed: sc_10\)/);
  s = server({ results: ten, audit: [{ kind: 'false_guarantee' }] });
  r = await check({ env, fetchImpl: s.fetchImpl, sleep });
  assert.equal(r.ok, false); assert.match(r.line, /audit entries 1/);
});

test('the request limit is waited out, not treated as a failure', async () => {
  const s = server({ results: [{ scenario_id: 'sc_01', pass: true }], limitFirst: 2 });
  const r = await check({ env, fetchImpl: s.fetchImpl, sleep });
  assert.equal(r.ok, true);
  assert.equal(s.log.filter(l => l === 'GET /runs/current').length, 3);
});
