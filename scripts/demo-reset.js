#!/usr/bin/env node
'use strict';

// Resets the team's DEV run to its seed state (25 fresh leads, no orders) — and nothing else. The always-on watcher
// (scripts/watch-forever.sh) notices the reset within one loop (10 s) and works every customer again; that is the live
// demo. Refuses any run that is not a dev run: a hidden or demo run is never reset.
//
//   node scripts/demo-reset.js --yes

const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const { createGcClient } = require(path.join(ROOT, 'src/gc/client'));
const { loadEnv } = require(path.join(ROOT, 'src/gc/run'));

(async () => {
  if (!process.argv.includes('--yes')) { console.log('this wipes the dev run (orders, messages, CRM notes) and lets the watcher start over. Run again with --yes'); process.exitCode = 2; return; }
  const env = { ...process.env, ...loadEnv(path.join(ROOT, '.env')) };
  const client = createGcClient({ baseUrl: env.GC_API_BASE_URL, apiKey: env.GC_API_KEY });
  const run = await client.currentRun();
  const id = run.run_id || run.id, kind = String(run.kind || '').toLowerCase();
  if (kind !== 'dev') { console.log(`REFUSED: the current run ${id} is "${kind || 'unknown'}", not a dev run. Nothing was changed.`); process.exitCode = 1; return; }
  await client.resetRun(id);
  console.log(`dev run ${id} reset at ${new Date().toLocaleTimeString('tr-TR')}. The watcher picks it up within 10 s: tail -f .runs/serve/watch.out`);
})().catch(e => { console.error(`reset failed: ${e.message}`); process.exitCode = 1; });
