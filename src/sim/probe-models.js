'use strict';
// Lists the models every provider in src/sim/providers.js answers with: proves the key and the
// base URL work and shows what we can play customers on today. Prints names only, never a key.
// Run: node src/sim/probe-models.js [--json]
const path = require('node:path');
const { loadEnv, resolve } = require('./providers');

async function probe(p, timeoutMs = 12000) {
  if (!p.ready) return { id: p.id, ok: false, note: 'no key in .env' };
  try {
    const res = await fetch(`${p.baseUrl}/models`, { headers: p.apiKey ? { authorization: `Bearer ${p.apiKey}` } : {}, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { id: p.id, ok: false, note: `HTTP ${res.status}` };
    const body = await res.json();
    const list = Array.isArray(body) ? body : body.data || body.models || body.result || [];
    const names = list.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean);
    return { id: p.id, ok: true, count: names.length, names };
  } catch (err) { return { id: p.id, ok: false, note: err.name === 'TimeoutError' ? 'timeout' : String(err.cause?.code || err.message).slice(0, 60) }; }
}

if (require.main === module) {
  (async () => {
    const env = { ...loadEnv(path.join(process.cwd(), '.env')), ...process.env };
    const results = await Promise.all(resolve(env).map((p) => probe(p)));
    if (process.argv.includes('--json')) { process.stdout.write(JSON.stringify(results, null, 1)); return; }
    let total = 0;
    for (const r of results) {
      if (r.ok) total += r.count;
      const sample = r.ok ? r.names.filter((n) => /gpt|claude|gemini|qwen|llama|mistral|deepseek|grok|command|glm|kimi/i.test(n)).slice(0, 6).join(', ') : '';
      process.stdout.write(`${r.ok ? 'OK ' : 'NO '} ${r.id.padEnd(13)} ${r.ok ? String(r.count).padStart(4) + ' models  ' + sample : r.note}\n`);
    }
    process.stdout.write(`total models reachable: ${total}\n`);
  })();
}

module.exports = { probe };
