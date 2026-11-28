'use strict';
// OpenAI-compatible endpoints we hold keys for (see .env). Used by the model probe and by the
// self-play bench to play customers and sellers on many different models.
// A base URL listed here is only trusted after `node src/sim/probe-models.js` has listed its models.

const PROVIDERS = [
  { id: 'local-qwen', base: 'http://127.0.0.1:8091/v1', key: null },
  { id: 'openai', base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  { id: 'openrouter', base: 'https://openrouter.ai/api/v1', key: 'OPENROUTER_API_KEY' },
  { id: 'groq', base: 'https://api.groq.com/openai/v1', key: 'GROQ_API_KEY' },
  { id: 'mistral', base: 'https://api.mistral.ai/v1', key: 'MISTRAL_API_KEY' },
  { id: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'GEMINI_API_KEY' },
  { id: 'cohere', base: 'https://api.cohere.ai/compatibility/v1', key: 'COHERE_API_KEY' },
  { id: 'cloudflare', base: 'https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1', key: 'CLOUDFLARE_API_KEY' },
  { id: 'nscale', base: 'https://inference.api.nscale.com/v1', key: 'NSCALE_API_KEY' },
  { id: 'ollama-cloud', base: 'https://ollama.com/v1', key: 'OLLAMA_CLOUD_API_KEY' },
  { id: 'opencode-zen', base: 'https://opencode.ai/zen/v1', key: 'OPENCODE_ZEN_API_KEY' },
  { id: 'kilo-code', base: 'https://api.kilo.ai/api/openrouter', key: 'KILO_CODE_API_KEY' },
  { id: 'aion-labs', base: 'https://api.aionlabs.ai/v1', key: 'AION_LABS_API_KEY' },
];

function loadEnv(file) {
  const out = {};
  let text = '';
  try { text = require('node:fs').readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

function resolve(env = process.env) {
  return PROVIDERS.map((p) => ({
    id: p.id,
    baseUrl: p.base.replace(/\{([A-Z_]+)\}/g, (_, name) => env[name] || ''),
    apiKey: p.key ? env[p.key] || '' : '',
    ready: !p.key || !!env[p.key],
  }));
}

module.exports = { PROVIDERS, loadEnv, resolve };
