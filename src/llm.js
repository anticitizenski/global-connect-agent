'use strict';

const { spawn } = require('node:child_process');
const { mkdtemp, mkdir, writeFile, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

class LimitError extends Error {
  constructor() { super('Codex subscription usage/rate limit reached'); this.name = 'LimitError'; this.code = 'LLM_LIMIT'; }
}
function positive(value, fallback, name) {
  const n = Number(value ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`Invalid ${name}`);
  return n;
}
// Process-wide FIFO: separate seller/judge/persona clients share the same slots.
let active = 0;
const waiting = [];
function acquire() {
  const cap = positive(process.env.LLM_CONCURRENCY, 6, 'LLM_CONCURRENCY');
  return new Promise(resolve => {
    waiting.push({ cap, resolve });
    drain();
  });
}
function drain() {
  while (waiting.length && active < waiting[0].cap) {
    active++;
    waiting.shift().resolve(() => { active--; drain(); });
  }
}
const limitMessage = /usage[ _-]*limit|rate[ _-]*limit|too many requests|quota.{0,40}(?:exceed|exhaust)|(?:reached|exceeded|hit).{0,30}(?:usage|message|request) limit/i;
function runCodex(binary, args, options, prompt, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { ...options, stdio: ['pipe', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
    let stderr = '', limited = false, timedOut = false;
    const kill = () => {
      try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {}
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk.toString()).slice(-32768);
      if (limitMessage.test(stderr)) { limited = true; kill(); }
    });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (limited) return reject(new LimitError());
      if (timedOut) { const error = new Error('Codex timeout'); error.name = 'TimeoutError'; return reject(error); }
      // Do not expose stderr: a CLI may echo prompt data or account details.
      if (code !== 0) { const error = new Error(`Codex exited ${code ?? signal}`); error.retryable = true; return reject(error); }
      resolve();
    });
    child.stdin.on('error', () => {}); // EPIPE after early exit is reported by close.
    child.stdin.end(prompt);
  });
}
async function codexComplete(req, opts, model) {
  const timeout = positive(opts.timeoutMs ?? process.env.LLM_TIMEOUT_MS, 120000, 'LLM_TIMEOUT_MS');
  const deadline = performance.now() + timeout;
  const dir = await mkdtemp(join(tmpdir(), 'gc-codex-'));
  try {
    const cwd = join(dir, 'work'), schemaFile = join(dir, 'schema.json'), output = join(dir, 'output.json');
    await mkdir(cwd);
    await writeFile(schemaFile, JSON.stringify(strictSchema(req.schema)), { mode: 0o600 });
    const env = { ...process.env };
    if (process.env.CODEX_HOME_RUNTIME) env.CODEX_HOME = resolve(process.env.CODEX_HOME_RUNTIME);
    for (const key of Object.keys(env)) if (/API_KEY|TOKEN|SECRET|PASSWORD/i.test(key) || key.startsWith('CODEX_') && key !== 'CODEX_HOME') delete env[key];
    delete env.PWD; delete env.OLDPWD;
    const args = ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-m', model,
      '-c', `model_reasoning_effort=${req.cheap ? 'low' : 'medium'}`,
      '--ignore-user-config', '--ignore-rules', '-c', 'approval_policy="never"',
      '-c', 'forced_login_method="chatgpt"', '-c', 'features.shell_tool=false',
      '-c', 'features.apps=false', '-c', 'features.multi_agent=false', '-c', 'web_search="disabled"',
      '--output-schema', schemaFile, '-o', output, '-'];
    const prompt = 'Return only the requested JSON. Do not use tools or inspect files.\n' +
      JSON.stringify({ system: req.system || '', messages: req.messages || [] });
    for (let attempt = 0; attempt < 2; attempt++) {
      await rm(output, { force: true });
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) { const error = new Error('Codex timeout'); error.name = 'TimeoutError'; throw error; }
      try {
        await runCodex(opts.codexBin || process.env.CODEX_BIN || '/Applications/Codex.app/Contents/Resources/codex',
          args, { cwd, env }, prompt, remaining);
        return validate(JSON.parse(await readFile(output, 'utf8')), req.schema);
      } catch (error) { if (!error.retryable || attempt === 1) throw error; }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const ENDPOINTS = Object.freeze({
  openai: 'https://api.openai.com/v1/responses',
  anthropic: 'https://api.anthropic.com/v1/messages',
});

// Validate locally too: structured-output refusals/truncation are not valid objects.
function validate(value, schema, path = '$') {
  if (!schema) return value;
  if (schema.anyOf) {
    if (!schema.anyOf.some(s => { try { validate(value, s, path); return true; } catch { return false; } })) {
      throw new Error(`Invalid structured response at ${path}`);
    }
    return value;
  }
  const types = schema.type ? [].concat(schema.type) : [];
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (types.length && !types.includes(type) && !(types.includes('integer') && Number.isInteger(value))) {
    throw new Error(`Invalid structured response type at ${path}`);
  }
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`Invalid enum at ${path}`);
  if (typeof value === 'number' && (!Number.isFinite(value) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) {
    throw new Error(`Invalid number at ${path}`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) throw new Error(`Missing required key ${path}.${key}`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (schema.additionalProperties === false && !Object.hasOwn(schema.properties || {}, key)) {
        throw new Error(`Unexpected key ${path}.${key}`);
      }
      if (schema.properties?.[key]) validate(item, schema.properties[key], `${path}.${key}`);
    }
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => validate(v, schema.items, `${path}[${i}]`));
  return value;
}

// Responses strict mode requires every property to be required. Optional fields are nullable.
function strictSchema(schema) {
  const s = structuredClone(schema);
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.properties) {
      const required = new Set(node.required || []);
      for (const [key, child] of Object.entries(node.properties)) {
        visit(child);
        if (!required.has(key)) node.properties[key] = { anyOf: [child, { type: 'null' }] };
      }
      node.required = Object.keys(node.properties);
      node.additionalProperties = false;
    }
    if (node.items) visit(node.items);
    for (const key of ['anyOf', 'oneOf', 'allOf']) node[key]?.forEach(visit);
    if (node.$defs) Object.values(node.$defs).forEach(visit);
  }
  visit(s);
  return s;
}

function createLLM(opts = {}) {
  const provider = opts.provider || process.env.LLM_PROVIDER || 'openai';
  const requests = [];
  const responses = opts.responses ?? opts.script ?? [];
  let index = 0;
  const model = opts.model || process.env.LLM_MODEL || (provider === 'anthropic' ? 'claude-sonnet-4-5' : 'gpt-6-astra');
  const cheapModel = opts.cheapModel || opts.modelCheap || process.env.LLM_MODEL_CHEAP || model;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const sleep = opts.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  if (!['fake', 'openai', 'anthropic', 'codex'].includes(provider)) throw new Error(`Unknown LLM provider: ${provider}`);

  async function execute(req) {
    if (!req.schema || req.schema.type !== 'object') throw new Error('An object JSON schema is required');
    requests.push(structuredClone(req));
    if (provider === 'fake') {
      const step = typeof responses === 'function' ? responses : responses[index++];
      if (step === undefined) throw new Error('Fake LLM script exhausted');
      const result = typeof step === 'function' ? await step(structuredClone(req)) : step;
      if (result instanceof Error) throw result;
      return validate(structuredClone(result), req.schema);
    }
    if (provider === 'codex') return codexComplete(req, opts, req.cheap ? cheapModel : model);
    const apiKey = opts.apiKey || process.env[provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'];
    if (!apiKey) throw new Error(`Missing ${provider} API key`);
    const body = provider === 'openai' ? {
      model: req.cheap ? cheapModel : model,
      instructions: req.system || '', input: req.messages || [],
      text: { format: { type: 'json_schema', name: req.schemaName || 'response', strict: true, schema: strictSchema(req.schema) } },
    } : {
      model: req.cheap ? cheapModel : model, max_tokens: opts.maxTokens || 8192,
      system: req.system || '', messages: req.messages || [],
      output_config: { format: { type: 'json_schema', schema: req.schema } },
    };
    for (let attempt = 0; attempt <= 2; attempt++) {
      const controller = new AbortController();
      let timer;
      try {
        const data = await Promise.race([
          (async () => {
            const response = await fetchImpl(opts.baseUrl || ENDPOINTS[provider], {
              method: 'POST', signal: controller.signal,
              headers: { 'content-type': 'application/json', ...(provider === 'openai'
                ? { authorization: `Bearer ${apiKey}` }
                : { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }) },
              body: JSON.stringify(body),
            });
            if (!response.ok) {
              const error = new Error(`LLM HTTP ${response.status}`);
              error.status = response.status;
              throw error;
            }
            return response.json();
          })(),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              const error = new Error('LLM timeout'); error.name = 'TimeoutError'; reject(error);
            }, opts.timeoutMs ?? 60000);
          }),
        ]);
        if (data.status === 'incomplete' || data.stop_reason === 'max_tokens') throw new Error('Truncated LLM response');
        const content = provider === 'anthropic' ? data.content || [] : (data.output || []).flatMap(item => item.content || []);
        if (content.some(c => c.type === 'refusal')) throw new Error('LLM refused structured response');
        const output = provider === 'openai' && typeof data.output_text === 'string' ? data.output_text
          : content.filter(c => c.type === 'text' || c.type === 'output_text').map(c => c.text).join('');
        return validate(JSON.parse(output), req.schema);
      } catch (error) {
        if (!(error.status === 429 || error.status >= 500 && error.status <= 599) || attempt === 2) throw error;
      } finally { clearTimeout(timer); }
      await sleep(250 * 2 ** attempt);
    }
  }
  const calls = [];
  let inFlight = 0;
  async function complete(req) {
    const queued = performance.now();
    const release = await acquire();
    const started = performance.now();
    const call = { model: req.cheap ? cheapModel : model, startedAt: new Date().toISOString(), queueMs: started - queued };
    inFlight++;
    try { const result = await execute(req); call.ok = true; return result; }
    catch (error) { call.ok = false; call.error = error.name; throw error; }
    finally { call.latencyMs = performance.now() - started; calls.push(call); inFlight--; release(); }
  }
  function stats() {
    const totalLatencyMs = calls.reduce((sum, c) => sum + c.latencyMs, 0);
    return { count: calls.length, succeeded: calls.filter(c => c.ok).length, failed: calls.filter(c => !c.ok).length,
      inFlight, totalLatencyMs, averageLatencyMs: calls.length ? totalLatencyMs / calls.length : 0, calls: structuredClone(calls) };
  }
  return { complete, requests, provider, stats };
}

module.exports = { createLLM, validate, strictSchema, ENDPOINTS, LimitError };
