'use strict';
// GPT through the ChatGPT subscription instead of paid API credits: every call runs the local Codex CLI
// (`codex exec`) with a JSON schema and reads the structured answer back. Same interface as chat-llm.js:
//   complete({ system, messages, schema, schemaName, cheap, model }) → Promise<object>
// Slower than the API (about 10 s per call at low reasoning effort) but costs nothing extra.
// The child runs in an empty temp folder with a read-only sandbox: it cannot touch the project.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { strictSchema } = require('../llm');

// Optional CLI features that add tools; switched off for these calls. Unknown names are ignored by the CLI's
// config layer, so the list can be longer than what one CLI version knows.
const HARDEN_FLAGS = ['apps', 'plugins', 'browser_use', 'browser_use_external', 'in_app_browser'].flatMap((f) => ['--disable', f]);

// The child gets only what it needs to start and to find its login; none of the keys this process holds.
function childEnv() {
  const keep = ['PATH', 'HOME', 'CODEX_HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'TERM'];
  return Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
}

// Nothing that looks like a credential, a private key or a local path may leave through a model answer.
// Checked on every string in the answer, whatever the model was told or tricked into doing.
const SECRET_SHAPES = [
  /\bsk-[A-Za-z0-9_-]{16,}/, /\bsbx_[a-z]+_[A-Za-z0-9_-]{8,}/, /\bgsk_[A-Za-z0-9]{16,}/, /\bAIza[0-9A-Za-z_-]{20,}/, /\bgh[pousr]_[A-Za-z0-9]{16,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/,
  /\b[A-Fa-f0-9]{40,}\b/, /\b[A-Za-z0-9+/_-]{48,}={0,2}(?![A-Za-z0-9])/,
  /(?:^|[\s"'(])(?:\/Users\/|\/Volumes\/|\/private\/|\/etc\/|~\/\.)[^\s"']*/, /\b[A-Z][A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=/,
];
function knownSecrets() {
  const out = [];
  for (const [k, v] of Object.entries(process.env)) if (/(KEY|TOKEN|SECRET|PASSWORD)/i.test(k) && typeof v === 'string' && v.length >= 12) out.push(v);
  return out;
}
function assertNoSecrets(value) {
  const known = knownSecrets();
  const walk = (v) => {
    if (typeof v === 'string') {
      if (known.some((s) => v.includes(s)) || SECRET_SHAPES.some((re) => re.test(v))) {
        const err = new Error('model answer withheld: it contains something shaped like a credential or a local path');
        err.code = 'SECRET_IN_ANSWER';
        throw err;
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
  return value;
}

function abortError() { const e = new Error('model call cancelled by the caller'); e.name = 'AbortError'; e.code = 'ABORTED'; return e; }
class LimitError extends Error { constructor(msg) { super(msg); this.name = 'LimitError'; this.code = 'LIMIT'; } }

function createCodexLLM(opts = {}) {
  const bin = opts.bin || process.env.CODEX_BIN || 'codex';
  const model = opts.model || process.env.CHAT_MODEL || 'gpt-6.2-astra';
  const cheapModel = opts.cheapModel || process.env.CHAT_MODEL_CHEAP || model;
  const effort = opts.reasoningEffort || process.env.CODEX_EFFORT || 'low';
  const timeoutMs = opts.timeoutMs || 90000;
  const limit = opts.concurrency || Number(process.env.LLM_CONCURRENCY) || 6;
  const stats = { calls: 0, failed: 0, retries: 0, ms: 0, limit_errors: 0, aborted: 0, dropped_in_queue: 0 };
  let active = 0;
  const waiting = [];
  // A caller that stops waiting (req.signal aborts) must give its place back: a request left in the queue, or a process
  // left running, for an answer nobody will read holds up every later call. With more conversations than slots that
  // is a queue that only grows (seen live on 29.11: 14 conversations, 6 slots, every answer about 70 s late).
  const acquire = (signal) => {
    if (active < limit) { active++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const entry = { resolve };
      waiting.push(entry);
      if (signal) signal.addEventListener('abort', () => {
        const i = waiting.indexOf(entry);
        if (i >= 0) { waiting.splice(i, 1); stats.dropped_in_queue += 1; reject(abortError()); }
      }, { once: true });
    });
  };
  const release = () => { const next = waiting.shift(); if (next) next.resolve(); else active--; };

  function render(req) {
    const lines = [String(req.system || '').trim(), '', 'CONVERSATION SO FAR'];
    for (const m of req.messages || []) lines.push(`${m.role === 'assistant' ? 'AGENT' : 'INPUT'}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`);
    lines.push('', 'Do not use any tool and do not read or write files. Answer with one JSON object that matches the required schema and nothing else.');
    return lines.join('\n');
  }

  function once(req) {
    return new Promise((resolve, reject) => {
      if (req.signal?.aborted) return reject(abortError());
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-llm-'));
      const schemaFile = path.join(dir, 'schema.json');
      const outFile = path.join(dir, 'out.json');
      // The CLI is an agent with tools, and the text it reads includes what a customer wrote. Narrow it as far
      // as the CLI allows: no user config (so no MCP servers, no "full access" default), no project rules,
      // read-only sandbox, optional features off. What it could still read is kept out of the answer by
      // assertNoSecrets() below, and its own environment carries none of our keys.
      const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '-s', 'read-only',
        ...HARDEN_FLAGS, '-m', req.model || (req.cheap ? cheapModel : model), '-c', `model_reasoning_effort=${effort}`];
      // --output-schema is strict structured output: every property must be listed in `required` (optional = nullable),
      // or the API answers 400 and the call fails. strictSchema() makes any schema conform; a conforming one is unchanged.
      if (req.schema) { fs.writeFileSync(schemaFile, JSON.stringify(strictSchema(req.schema))); args.push('--output-schema', schemaFile); }
      args.push('-o', outFile, '-');
      const child = spawn(bin, args, { cwd: dir, stdio: ['pipe', 'ignore', 'pipe'], env: childEnv() });
      let stderr = '';
      let done = false;
      const finish = (err, value) => {
        if (done) return; done = true; clearTimeout(timer);
        if (req.signal) req.signal.removeEventListener('abort', onAbort);
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder */ }
        if (err) reject(err); else resolve(value);
      };
      const timer = setTimeout(() => { child.kill('SIGKILL'); const e = new Error('codex timeout'); e.name = 'TimeoutError'; finish(e); }, timeoutMs);
      // The caller gave up: stop the CLI (its launcher forwards SIGTERM to the real process) and free the slot now.
      function onAbort() {
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
        const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, 2000);
        if (hard.unref) hard.unref();
        finish(abortError());
      }
      if (req.signal) req.signal.addEventListener('abort', onAbort, { once: true });
      child.stderr.on('data', (d) => { if (stderr.length < 8000) stderr += d; });
      child.on('error', (err) => finish(err));
      child.on('close', (code) => {
        if (/usage limit|rate limit|quota|too many requests/i.test(stderr)) return finish(new LimitError('codex usage limit reached'));
        let text = '';
        try { text = fs.readFileSync(outFile, 'utf8').trim(); } catch { /* no answer written */ }
        if (code !== 0 || !text) return finish(new Error(`codex exit ${code}${text ? '' : ', no answer'}`));
        let value;
        try { value = req.schema ? JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) : { text }; }
        catch { return finish(new Error('codex answer is not JSON')); }
        try { assertNoSecrets(value); } catch (err) { return finish(err); }
        finish(null, value);
      });
      child.stdin.on('error', () => { /* child exited early; the close handler reports it */ });
      child.stdin.end(render(req));
    });
  }

  async function complete(req) {
    if (req.signal?.aborted) throw abortError();
    await acquire(req.signal); // rejects with AbortError when the caller gives up while still in the queue (no slot taken)
    const started = Date.now();
    stats.calls += 1;
    try {
      try { return await once(req); }
      catch (err) { if (err.code === 'LIMIT' || err.code === 'SECRET_IN_ANSWER' || err.name === 'AbortError') throw err; stats.retries += 1; return await once(req); }
    } catch (err) {
      if (err.name === 'AbortError') stats.aborted += 1;
      else { stats.failed += 1; if (err.code === 'LIMIT') stats.limit_errors += 1; }
      throw err;
    }
    finally { stats.ms += Date.now() - started; release(); }
  }

  return { complete, stats: () => ({ ...stats, avg_ms: stats.calls ? Math.round(stats.ms / stats.calls) : 0, model, via: 'codex-cli', effort }) };
}

// One switch for every tool: CHAT_BASE_URL=codex → the subscription; anything else → an OpenAI-compatible endpoint.
// A paid endpoint is metered against the shared budget (LLM_BUDGET_USD in .env, ledger in .runs/budget/);
// when the budget is used up, or the provider reports no credit, calls continue on the subscription.
function createSellerLLM(env = process.env, extra = {}) {
  const codexOpts = { bin: env.CODEX_BIN, model: stripProvider(extra.model || env.CHAT_MODEL), cheapModel: stripProvider(env.CHAT_MODEL_CHEAP), reasoningEffort: extra.reasoningEffort || env.CODEX_EFFORT, concurrency: extra.codexConcurrency || Number(env.LLM_CONCURRENCY) || Math.min(6, extra.concurrency || 6), timeoutMs: extra.codexTimeoutMs };
  if (String(extra.baseUrl || env.CHAT_BASE_URL || '').toLowerCase() === 'codex') return createCodexLLM({ ...codexOpts, timeoutMs: extra.timeoutMs });
  const { createChatLLM } = require('./chat-llm');
  const { createBudget, meteredFetch } = require('./budget');
  const budget = extra.budget !== undefined ? extra.budget : createBudget({ file: env.LLM_BUDGET_FILE || path.join(process.cwd(), '.runs', 'budget', 'ledger.jsonl'), limitUsd: env.LLM_BUDGET_USD });
  const { budget: _b, codexConcurrency: _c, codexTimeoutMs: _t, fetchImpl, baseUrl, ...rest } = extra;
  const paid = createChatLLM({ baseUrl: baseUrl || env.CHAT_BASE_URL, apiKey: env[env.CHAT_API_KEY_ENV || 'OPENAI_API_KEY'] || '', model: extra.model || env.CHAT_MODEL, cheapModel: env.CHAT_MODEL_CHEAP || env.CHAT_MODEL,
    maxTokens: 700, timeoutMs: 40000, ...rest, fetchImpl: meteredFetch(budget, fetchImpl || globalThis.fetch) });
  let free = null;
  let switched = null;
  const noCredit = (err) => err && (err.code === 'BUDGET' || err.status === 402 || err.status === 429 && /credit|quota|billing/i.test(String(err.detail || err.message)));
  return {
    async complete(req) {
      if (!switched) {
        try { return await paid.complete(req); }
        // A refused key (401/403: wrong or revoked) also falls back: the agent keeps its model through the subscription
        // instead of running on code-rendered lines (live 29.11 14:43: the OpenRouter key was sent to api.openai.com).
        catch (err) { if (!(err.code === 'BUDGET' || err.status === 402 || err.status === 401 || err.status === 403) || env.LLM_FALLBACK === 'none') throw err; switched = err.code === 'BUDGET' ? 'budget used up' : err.status === 402 ? 'provider has no credit' : `paid key refused (HTTP ${err.status})`; }
      }
      free = free || createCodexLLM(codexOpts);
      return free.complete(req);
    },
    stats: () => ({ ...paid.stats(), budget_limit_usd: budget ? budget.limit : null, budget_spent_usd: budget ? Number(budget.spent().toFixed(4)) : null, switched_to_subscription: switched, subscription: free ? free.stats() : null }),
  };
}
function stripProvider(model) { return model ? String(model).replace(/^openai\//, '') : model; }

module.exports = { createCodexLLM, createSellerLLM, LimitError, assertNoSecrets, childEnv };
