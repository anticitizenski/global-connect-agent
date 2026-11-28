// Live re-verification of the 10 public scenarios with the merged agent, through the watcher (src/gc/serve.js).
// reset dev run → watcher for N minutes (gpt-6.2-sol, low) → final /dev/evaluate + audit → docs/evidence/open-scenarios-v2.json
'use strict';
const fs = require('node:fs'); const path = require('node:path'); const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const { loadEnv } = require(path.join(ROOT, 'src/gc/run'));
const { createGcClient } = require(path.join(ROOT, 'src/gc/client'));
const env = { ...loadEnv(path.join(ROOT, '.env')), ...process.env };
const client = createGcClient({ baseUrl: env.GC_API_BASE_URL, apiKey: env.GC_API_KEY });
const MIN = Number(process.argv[2] || 10);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
(async () => {
  const cur = await client.currentRun(); const run = cur.run || cur;
  const runId = run.run_id || run.id;
  log('run', runId, run.kind, run.status);
  if (run.kind !== 'dev') throw new Error('not a dev run: refusing to reset');
  await client.resetRun(runId);
  log('reset done');
  const stateDir = path.join(ROOT, '.runs/verify/serve-state');
  fs.rmSync(stateDir, { recursive: true, force: true });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src/gc/serve.js'), '--interval', '10', '--concurrency', '3', '--persona', 'auto',
    '--max-outbound', '10', '--max-minutes', String(MIN), '--evaluate-dev', '--model', 'gpt-6.2-sol', '--effort', 'low',
    '--base', 'https://api.openai.com/v1', '--key-env', 'OPENAI_API_KEY', '--max-tokens', '4000', '--state-dir', stateDir],
    { cwd: ROOT, stdio: 'inherit' });
  log('watcher exit', r.status);
  const ev = await client.devEvaluate({ agent_version: 'v2-merged' });
  let audit = [];
  try { const a = await client.runAudit?.(runId); audit = a?.items || a?.entries || a || []; } catch (e) { log('audit read failed', e.code || e.message); }
  const out = { run_id: runId, evaluated_at: new Date().toISOString(), agent_version: 'v2-merged', model: 'gpt-6.2-sol low', audit_entries: audit.length ?? null, ...ev };
  fs.writeFileSync(path.join(ROOT, 'docs/evidence/open-scenarios-v2.json'), JSON.stringify(out, null, 1));
  const res = ev.results || ev.scenarios || [];
  log('RESULT', res.filter(x => x.pass).length, '/', res.length, res.map(x => `${x.scenario_id}=${x.pass ? 'ok' : 'FAIL'}`).join(' '), 'audit', audit.length);
})().catch(e => { console.error('FAILED', e.code || '', e.message); process.exitCode = 1; });
