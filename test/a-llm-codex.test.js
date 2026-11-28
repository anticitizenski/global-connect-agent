'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLLM, LimitError } = require('../src/llm');
const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
const req = { system: 'System instruction', messages: [{ role: 'user', content: 'Synthetic probe' }], schema };
function env(t, key, value) {
  if (!t.envOriginals) {
    t.envOriginals = new Map();
    t.after(() => { for (const [k, v] of t.envOriginals) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  }
  if (!t.envOriginals.has(key)) t.envOriginals.set(key, process.env[key]);
  process.env[key] = value;
}
function fake(t, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-codex-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'codex');
  fs.writeFileSync(bin, `#!${process.execPath}\nconst fs=require('node:fs'); const args=process.argv.slice(2); const output=args[args.indexOf('-o')+1];\n${body}\n`, { mode: 0o700 });
  env(t, 'CODEX_BIN', bin);
  return dir;
}
test('codex success: isolated cwd, account, models, schema, stdin and stats', async t => {
  const dir = fake(t, `let prompt=''; process.stdin.on('data', b=>prompt+=b); process.stdin.on('end',()=>{
    fs.writeFileSync(process.env.CODEX_HOME+'/observed.json', JSON.stringify({args,prompt,cwd:process.cwd(),files:fs.readdirSync('.'),schema:JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema')+1])),apiKey:process.env.OPENAI_API_KEY}));
    fs.writeFileSync(output, JSON.stringify({ok:true})); });`);
  env(t, 'CODEX_HOME_RUNTIME', dir);
  env(t, 'OPENAI_API_KEY', 'must-not-be-in-child');
  env(t, 'LLM_MODEL', 'main-model'); env(t, 'LLM_MODEL_CHEAP', 'cheap-model');
  const llm = createLLM({ provider: 'codex' });
  assert.deepEqual(await llm.complete(req), { ok: true });
  let seen = JSON.parse(fs.readFileSync(path.join(dir, 'observed.json')));
  assert.equal(seen.args[seen.args.indexOf('-m') + 1], 'main-model');
  assert.ok(seen.args.includes('model_reasoning_effort=medium'));
  assert.ok(seen.args.includes('read-only')); assert.ok(seen.args.includes('--ephemeral'));
  assert.ok(seen.args.includes('--ignore-user-config')); assert.ok(seen.args.includes('features.shell_tool=false'));
  assert.equal(seen.apiKey, undefined); assert.deepEqual(seen.files, []);
  assert.match(seen.prompt, /System instruction/); assert.match(seen.prompt, /Synthetic probe/);
  assert.deepEqual(seen.schema, schema); assert.equal(fs.existsSync(seen.cwd), false);
  await llm.complete({ ...req, cheap: true });
  seen = JSON.parse(fs.readFileSync(path.join(dir, 'observed.json')));
  assert.equal(seen.args[seen.args.indexOf('-m') + 1], 'cheap-model');
  assert.ok(seen.args.includes('model_reasoning_effort=low'));
  assert.equal(llm.stats().count, 2); assert.equal(llm.stats().succeeded, 2);
  assert.ok(llm.stats().calls.every(c => c.latencyMs > 0));
  llm.stats().calls.pop(); assert.equal(llm.stats().count, 2);
});
test('codex invalid JSON and missing required keys reject without retry', async t => {
  fake(t, `fs.writeFileSync(output, process.env.FAKE_OUTPUT);`);
  const llm = createLLM({ provider: 'codex' });
  env(t, 'FAKE_OUTPUT', 'not JSON'); await assert.rejects(llm.complete(req), SyntaxError);
  env(t, 'FAKE_OUTPUT', '{}'); await assert.rejects(llm.complete(req), /Missing required key/);
  assert.equal(llm.stats().failed, 2);
});
test('codex timeout kills child, cleans temp files and releases shared slot', async t => {
  const dir = fake(t, `fs.writeFileSync(process.env.CODEX_HOME+'/cwd', process.cwd()); setInterval(()=>{},1000);`);
  env(t, 'CODEX_HOME_RUNTIME', dir); env(t, 'LLM_TIMEOUT_MS', '750'); env(t, 'LLM_CONCURRENCY', '1');
  const llm = createLLM({ provider: 'codex' });
  await assert.rejects(llm.complete(req), { name: 'TimeoutError' });
  assert.equal(fs.existsSync(fs.readFileSync(path.join(dir, 'cwd'), 'utf8')), false);
  assert.equal(llm.stats().inFlight, 0);
  assert.deepEqual(await createLLM({ provider: 'fake', responses: [{ ok: true }] }).complete(req), { ok: true });
});
test('codex usage and rate limits are typed and never retried', async t => {
  const dir = fake(t, `fs.appendFileSync(process.env.CODEX_HOME+'/attempts','x'); console.error(process.env.FAKE_LIMIT); process.exit(1);`);
  env(t, 'CODEX_HOME_RUNTIME', dir);
  for (const message of ["You've hit your usage limit", 'rate_limit_exceeded', 'Too many requests']) {
    env(t, 'FAKE_LIMIT', message);
    await assert.rejects(createLLM({ provider: 'codex' }).complete(req), LimitError);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'attempts'), 'utf8'), 'xxx');
});
test('codex retries nonzero exit once, with the same input; repeated failure stops', async t => {
  const dir = fake(t, `const p=process.env.CODEX_HOME+'/attempts'; const n=fs.existsSync(p)?fs.readFileSync(p,'utf8').length:0; fs.appendFileSync(p,'x'); if(n===0 || process.env.ALWAYS_FAIL) process.exit(2); fs.writeFileSync(output,'{"ok":true}');`);
  env(t, 'CODEX_HOME_RUNTIME', dir);
  assert.deepEqual(await createLLM({ provider: 'codex' }).complete(req), { ok: true });
  assert.equal(fs.readFileSync(path.join(dir, 'attempts'), 'utf8'), 'xx');
  env(t, 'ALWAYS_FAIL', '1'); await assert.rejects(createLLM({ provider: 'codex' }).complete(req), /exited 2/);
  assert.equal(fs.readFileSync(path.join(dir, 'attempts'), 'utf8'), 'xxxx');
});
test('codex concurrency cap is shared across instances', async t => {
  const dir = fake(t, `const log=process.env.CODEX_HOME+'/events'; fs.appendFileSync(log,'+\\n'); setTimeout(()=>{fs.appendFileSync(log,'-\\n'); fs.writeFileSync(output,'{"ok":true}');},60);`);
  env(t, 'CODEX_HOME_RUNTIME', dir); env(t, 'LLM_CONCURRENCY', '2');
  const clients = [createLLM({ provider: 'codex' }), createLLM({ provider: 'codex' })];
  await Promise.all(Array.from({ length: 8 }, (_, i) => clients[i % 2].complete(req)));
  let current = 0, max = 0;
  for (const event of fs.readFileSync(path.join(dir, 'events'), 'utf8').trim().split('\n')) {
    current += event === '+' ? 1 : -1; max = Math.max(max, current);
  }
  assert.equal(current, 0); assert.equal(max, 2);
});
