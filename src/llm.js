'use strict';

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
  if (!['fake', 'openai', 'anthropic'].includes(provider)) throw new Error(`Unknown LLM provider: ${provider}`);

  async function complete(req) {
    if (!req.schema || req.schema.type !== 'object') throw new Error('An object JSON schema is required');
    requests.push(structuredClone(req));
    if (provider === 'fake') {
      const step = typeof responses === 'function' ? responses : responses[index++];
      if (step === undefined) throw new Error('Fake LLM script exhausted');
      const result = typeof step === 'function' ? await step(structuredClone(req)) : step;
      if (result instanceof Error) throw result;
      return validate(structuredClone(result), req.schema);
    }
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
  return { complete, requests, provider };
}

module.exports = { createLLM, validate, strictSchema, ENDPOINTS };
