'use strict';
const { strictSchema } = require('../llm'); // strict mode: every property listed in `required`, or HTTP 400
// Model client for any OpenAI-compatible /chat/completions endpoint: the local llama-server
// (Qwen on this Mac), OpenRouter, Groq, DeepSeek, Together and so on. Same interface as src/llm.js:
//   complete({ system, messages, schema, schemaName, cheap, model }) → Promise<object>
// One base URL + key + model name per client, so one harness can compare many models.

function createChatLLM(opts = {}) {
  const baseUrl = String(opts.baseUrl || process.env.CHAT_BASE_URL || 'http://127.0.0.1:8091/v1').replace(/\/$/, '');
  const apiKey = opts.apiKey || process.env.CHAT_API_KEY || '';
  const model = opts.model || process.env.CHAT_MODEL || 'local';
  const cheapModel = opts.cheapModel || process.env.CHAT_MODEL_CHEAP || model;
  // Providers disagree on parameter names (newer OpenAI models want max_completion_tokens and
  // reject temperature). Start with the common form and adapt once from the provider's own 400.
  const dialect = { tokens: opts.tokenParam || 'max_tokens', temperature: true };
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || 120000;
  const limit = opts.concurrency || 4;
  // reasoningEffort: OpenRouter takes { reasoning: { effort } }; other OpenAI-compatible endpoints take reasoning_effort.
  const reasoningEffort = opts.reasoningEffort || null;
  const isOpenRouter = /openrouter\.ai/i.test(baseUrl);
  const stats = { calls: 0, failed: 0, retries: 0, ms: 0, prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, cost_usd: 0, priced_calls: 0 };
  function account(usage) {
    if (!usage || typeof usage !== 'object') return;
    stats.prompt_tokens += usage.prompt_tokens || 0;
    stats.completion_tokens += usage.completion_tokens || 0;
    stats.cached_tokens += usage.prompt_tokens_details?.cached_tokens || 0;
    stats.reasoning_tokens += usage.completion_tokens_details?.reasoning_tokens || 0;
    if (typeof usage.cost === 'number') { stats.cost_usd += usage.cost; stats.priced_calls += 1; }
  }
  let active = 0;
  const waiting = [];
  // A caller that gives up (req.signal) leaves the queue at once: see the same note in codex-llm.js.
  const abortError = () => { const e = new Error('model call cancelled by the caller'); e.name = 'AbortError'; e.code = 'ABORTED'; return e; };
  const acquire = (signal) => {
    if (active < limit) { active++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const entry = { resolve };
      waiting.push(entry);
      if (signal) signal.addEventListener('abort', () => { const i = waiting.indexOf(entry); if (i >= 0) { waiting.splice(i, 1); reject(abortError()); } }, { once: true });
    });
  };
  const release = () => { const next = waiting.shift(); if (next) next.resolve(); else active--; };

  async function once(req) {
    const body = {
      model: req.model || (req.cheap ? cheapModel : model),
      messages: [{ role: 'system', content: req.system || '' }, ...(req.messages || [])],
      ...(dialect.temperature ? { temperature: opts.temperature ?? 0.7 } : {}),
      [dialect.tokens]: opts.maxTokens || 900,
      ...(reasoningEffort ? (isOpenRouter ? { reasoning: { effort: reasoningEffort } } : { reasoning_effort: reasoningEffort }) : {}),
      ...(isOpenRouter ? { usage: { include: true } } : {}),
      ...(req.schema ? { response_format: { type: 'json_schema', json_schema: { name: req.schemaName || 'out', strict: true, schema: strictSchema(req.schema) } } } : {}),
    };
    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST', signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const sentTokens = body.max_tokens !== undefined ? 'max_tokens' : 'max_completion_tokens';
      const sentTemperature = body.temperature !== undefined;
      const detail = res.status === 400 ? await res.text().catch(() => '') : '';
      // A parallel call may already have adapted the dialect: retry with the current one instead of failing.
      if (/max_completion_tokens/.test(detail) && sentTokens === 'max_tokens' && dialect.tokens === 'max_completion_tokens') return once(req);
      if (/temperature/.test(detail) && sentTemperature && !dialect.temperature) return once(req);
      if (/max_completion_tokens/.test(detail) && dialect.tokens !== 'max_completion_tokens') { dialect.tokens = 'max_completion_tokens'; return once(req); }
      if (/temperature/.test(detail) && dialect.temperature) { dialect.temperature = false; return once(req); }
      const err = new Error(`chat HTTP ${res.status}`); err.status = res.status; err.detail = detail.slice(0, 300); throw err;
    }
    const data = await res.json();
    account(data.usage);
    const text = String(data.choices?.[0]?.message?.content ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    return req.schema ? JSON.parse(text) : { text };
  }

  async function complete(req) {
    if (req.signal?.aborted) throw abortError();
    await acquire(req.signal);
    const started = Date.now();
    stats.calls += 1;
    try {
      try { return await once(req); }
      catch (err) { if (req.signal?.aborted) throw err; stats.retries += 1; return await once(req); } // one retry: malformed JSON or a transient error (never after the caller gave up)
    } catch (err) { stats.failed += 1; throw err; }
    finally { stats.ms += Date.now() - started; release(); }
  }

  return { complete, stats: () => ({ ...stats, cost_usd: Math.round(stats.cost_usd * 1e6) / 1e6, reasoningEffort, avg_ms: stats.calls ? Math.round(stats.ms / stats.calls) : 0, model, baseUrl }) };
}

module.exports = { createChatLLM };
