const crypto = require('crypto');
const NodeCache = require('node-cache');
const { GoogleGenAI } = require('@google/genai');
const { buildGeminiContents } = require('./documentParser');
const { aiQueue } = require('./aiQueue');

const aiResponseCache = new NodeCache({ stdTTL: 180, checkperiod: 60, maxKeys: 500 });

const DEFAULT_GEMINI_MODELS = [
  'gemini-3-flash-preview',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
];

const DEFAULT_TIMEOUT_MS = 28000;
const STREAM_FIRST_CHUNK_TIMEOUT_MS = 22000;

const cooldowns = new Map();
const providerStats = new Map();
const geminiClients = new Map();
let geminiKeyCursor = 0;

/**
 * Collect unique, non-empty environment variable values across single, CSV, and indexed keys.
 */
function collectKeys({ singleNames = [], csvNames = [], indexedPrefix = null, maxIndex = 20 }) {
  const seen = new Set();
  const keys = [];

  const pushKey = (raw) => {
    const cleaned = String(raw || '').trim();
    if (!cleaned || cleaned === 'dummy-key' || seen.has(cleaned)) return;
    seen.add(cleaned);
    keys.push(cleaned);
  };

  for (const name of singleNames) {
    pushKey(process.env[name]);
  }
  for (const name of csvNames) {
    const val = String(process.env[name] || '');
    val.split(',').forEach(pushKey);
  }
  if (indexedPrefix) {
    for (let i = 1; i <= maxIndex; i += 1) {
      pushKey(process.env[`${indexedPrefix}_${i}`]);
    }
  }
  return keys;
}

function getGeminiKeys() {
  return collectKeys({
    singleNames: ['GEMINI_API_KEY'],
    csvNames: ['GEMINI_API_KEYS'],
    indexedPrefix: 'GEMINI_API_KEY',
  });
}

function getGeminiModels() {
  const configured = process.env.GEMINI_MODEL ? process.env.GEMINI_MODEL.trim() : null;
  return Array.from(new Set([configured, ...DEFAULT_GEMINI_MODELS].filter(Boolean)));
}

function getGeminiClient(apiKey) {
  if (!geminiClients.has(apiKey)) {
    geminiClients.set(apiKey, new GoogleGenAI({ apiKey }));
  }
  return geminiClients.get(apiKey);
}

/**
 * Normalize GitHub Models identifiers (e.g. "gpt-4o-mini" -> "openai/gpt-4o-mini").
 */
function normalizeGitHubModel(model) {
  const m = String(model || '').trim();
  if (!m) return null;
  if (m === 'gpt-4o-mini' || m === 'gpt-4o' || m === 'gpt-4.1-mini') return `openai/${m}`;
  return m;
}

/**
 * Normalize Hugging Face router endpoint if user left the legacy api-inference host in .env.
 */
function resolveHuggingFaceEndpoint() {
  const configured = String(process.env.HUGGINGFACE_ENDPOINT || '').trim();
  if (!configured || configured.includes('api-inference.huggingface.co')) {
    return 'https://router.huggingface.co/v1';
  }
  return configured.replace(/\/+$/, '');
}

/**
 * Build ordered list of non-Gemini failover providers configured via environment variables.
 */
function getFallbackProviders() {
  const providers = [];

  const groqKeys = collectKeys({ singleNames: ['GROQ_API_KEY'], csvNames: ['GROQ_API_KEYS'] });
  if (groqKeys.length > 0) {
    const envModel = process.env.GROQ_MODEL ? process.env.GROQ_MODEL.trim() : null;
    providers.push({
      id: 'groq',
      label: 'Groq Cloud',
      type: 'openai',
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      keys: groqKeys,
      models: Array.from(
        new Set(
          [
            envModel,
            'qwen/qwen3.8-27b',
            'llama-3.3-70b-versatile',
            'openai/gpt-oss-120b',
            'openai/gpt-oss-20b',
          ].filter(Boolean),
        ),
      ),
      supportsVision: false,
    });
  }

  const ghKeys = collectKeys({ singleNames: ['GITHUB_MODELS_TOKEN'], csvNames: ['GITHUB_MODELS_TOKENS'] });
  if (ghKeys.length > 0) {
    const envModel = normalizeGitHubModel(process.env.GITHUB_MODELS_MODEL);
    const rawEp = String(process.env.GITHUB_MODELS_ENDPOINT || '').trim();
    const endpoint =
      !rawEp || rawEp.includes('models.inference.ai.azure.com')
        ? 'https://models.github.ai/inference/chat/completions'
        : `${rawEp.replace(/\/+$/, '')}/chat/completions`;
    providers.push({
      id: 'github',
      label: 'GitHub Models',
      type: 'openai',
      endpoint,
      keys: ghKeys,
      headers: { Accept: 'application/vnd.github+json' },
      models: Array.from(
        new Set([envModel, 'openai/gpt-4o-mini', 'meta/Llama-3.3-70B-Instruct'].filter(Boolean)),
      ),
      supportsVision: true,
    });
  }

  const cohereKeys = collectKeys({ singleNames: ['COHERE_API_KEY'], csvNames: ['COHERE_API_KEYS'] });
  if (cohereKeys.length > 0) {
    const envModel = process.env.COHERE_MODEL ? process.env.COHERE_MODEL.trim() : null;
    providers.push({
      id: 'cohere',
      label: 'Cohere AI',
      type: 'cohere',
      endpoint: 'https://api.cohere.com/v2/chat',
      keys: cohereKeys,
      models: Array.from(new Set([envModel, 'command-r-plus-08-2024', 'command-r-08-2024'].filter(Boolean))),
      supportsVision: false,
    });
  }

  const mistralKeys = collectKeys({ singleNames: ['MISTRAL_API_KEY'], csvNames: ['MISTRAL_API_KEYS'] });
  if (mistralKeys.length > 0) {
    const ep = (process.env.MISTRAL_ENDPOINT || 'https://api.mistral.ai/v1').trim().replace(/\/+$/, '');
    providers.push({
      id: 'mistral',
      label: 'Mistral AI',
      type: 'openai',
      endpoint: ep.endsWith('/chat/completions') ? ep : `${ep}/chat/completions`,
      keys: mistralKeys,
      models: Array.from(
        new Set([process.env.MISTRAL_MODEL?.trim(), 'mistral-small-latest', 'open-mistral-nemo'].filter(Boolean)),
      ),
      supportsVision: false,
    });
  }

  const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (cfToken && cfAccount) {
    providers.push({
      id: 'cloudflare',
      label: 'Cloudflare Workers AI',
      type: 'openai',
      endpoint: `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/ai/v1/chat/completions`,
      keys: [cfToken],
      models: Array.from(
        new Set(
          [process.env.CLOUDFLARE_MODEL?.trim(), '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct'].filter(
            Boolean,
          ),
        ),
      ),
      supportsVision: false,
    });
  }

  const deepInfraKeys = collectKeys({ singleNames: ['DEEPINFRA_API_KEY'] });
  if (deepInfraKeys.length > 0) {
    const ep = (process.env.DEEPINFRA_ENDPOINT || 'https://api.deepinfra.com/v1/openai').trim().replace(/\/+$/, '');
    providers.push({
      id: 'deepinfra',
      label: 'DeepInfra',
      type: 'openai',
      endpoint: ep.endsWith('/chat/completions') ? ep : `${ep}/chat/completions`,
      keys: deepInfraKeys,
      models: Array.from(
        new Set([process.env.DEEPINFRA_MODEL?.trim(), 'meta-llama/Meta-Llama-3-8B-Instruct'].filter(Boolean)),
      ),
      supportsVision: false,
    });
  }

  const hfKeys = collectKeys({ singleNames: ['HUGGINGFACE_API_KEY'] });
  if (hfKeys.length > 0) {
    const ep = resolveHuggingFaceEndpoint();
    providers.push({
      id: 'huggingface',
      label: 'Hugging Face Router',
      type: 'openai',
      endpoint: ep.endsWith('/chat/completions') ? ep : `${ep}/chat/completions`,
      keys: hfKeys,
      models: Array.from(
        new Set([process.env.HUGGINGFACE_MODEL?.trim(), 'meta-llama/Llama-3.2-3B-Instruct'].filter(Boolean)),
      ),
      supportsVision: false,
    });
  }

  return providers;
}

function isCoolingDown(bucketKey) {
  const entry = cooldowns.get(bucketKey);
  if (!entry) return false;
  if (Date.now() >= entry.until) {
    cooldowns.delete(bucketKey);
    return false;
  }
  return true;
}

function setCooldown(bucketKey, durationMs, reason) {
  cooldowns.set(bucketKey, {
    until: Date.now() + durationMs,
    reason: String(reason || '').slice(0, 140),
  });
}

function recordStat(providerId, ok, model = null, latencyMs = 0, errorMsg = null) {
  const cur = providerStats.get(providerId) || {
    calls: 0,
    successes: 0,
    failures: 0,
    lastModel: null,
    lastLatencyMs: null,
    lastError: null,
    lastSuccessAt: null,
  };
  cur.calls += 1;
  if (ok) {
    cur.successes += 1;
    cur.lastModel = model;
    cur.lastLatencyMs = latencyMs;
    cur.lastError = null;
    cur.lastSuccessAt = new Date().toISOString();
  } else {
    cur.failures += 1;
    cur.lastError = String(errorMsg || '').slice(0, 140);
  }
  providerStats.set(providerId, cur);
}

function classifyFailureCooldown(errOrStatus, messageText = '') {
  const msg = String(messageText || errOrStatus?.message || '').toLowerCase();
  const status = typeof errOrStatus === 'number' ? errOrStatus : null;

  if (status === 401 || status === 402 || status === 403 || msg.includes('401') || msg.includes('402') || msg.includes('403') || msg.includes('invalid api') || msg.includes('subscription') || msg.includes('pre-paid credits')) {
    return { scope: 'key', durationMs: 15 * 60 * 1000, reason: msg || `HTTP ${status}` };
  }
  if (msg.includes('not valid json') || msg.includes('unexpected token') || msg.includes('unexpected response format')) {
    return { scope: 'key', durationMs: 5 * 60 * 1000, reason: msg || 'Non-JSON endpoint response' };
  }
  if (status === 404 || msg.includes('404') || msg.includes('not found') || msg.includes('no longer available') || msg.includes('model_not_found')) {
    return { scope: 'model', durationMs: 30 * 60 * 1000, reason: msg || 'Model unavailable (404)' };
  }
  if (status === 429 || msg.includes('429') || msg.includes('quota') || msg.includes('rate limit') || msg.includes('resource_exhausted')) {
    return { scope: 'key', durationMs: 65 * 1000, reason: msg || 'Rate limit (429)' };
  }
  if (status === 503 || status === 502 || msg.includes('503') || msg.includes('high demand') || msg.includes('unavailable') || msg.includes('overloaded')) {
    return { scope: 'model', durationMs: 45 * 1000, reason: msg || 'Service busy (503)' };
  }
  return { scope: 'provider', durationMs: 30 * 1000, reason: msg || 'Transient error' };
}

/**
 * Strip optional <think>...</think> reasoning traces emitted by open reasoning models.
 */
function stripThinkingTags(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
}

/**
 * Build OpenAI-compatible message content, embedding base64 image_url when vision is supported.
 */
function buildOpenAIMessages(promptText, parsedDoc, supportsVision) {
  const inlineData = parsedDoc?.inlinePart?.inlineData;
  if (inlineData && String(inlineData.mimeType || '').startsWith('image/')) {
    if (!supportsVision) return null;
    return [
      {
        role: 'user',
        content: [
          { type: 'text', text: promptText },
          {
            type: 'image_url',
            image_url: { url: `data:${inlineData.mimeType};base64,${inlineData.data}` },
          },
        ],
      },
    ];
  }
  return [{ role: 'user', content: promptText }];
}

/**
 * Parse raw SSE byte stream into { event, data } frames across arbitrary chunk splits.
 */
async function* parseSSEStream(readableStream) {
  const reader = readableStream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, '');
        if (!line) {
          currentEvent = null;
          continue;
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          yield { event: currentEvent, data };
        }
      }
    }
    if (buffer.trim().startsWith('data:')) {
      yield { event: currentEvent, data: buffer.trim().slice(5).trim() };
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Attempt Gemini generation across rotated keys and available models.
 */
async function tryGeminiGenerate({ contents, fastMode = false }) {
  const keys = getGeminiKeys();
  if (keys.length === 0) return null;

  const models = getGeminiModels();
  const startIdx = geminiKeyCursor;
  geminiKeyCursor = (geminiKeyCursor + 1) % keys.length;

  let lastError = null;
  const orderedIndices = keys.map((_, offset) => (startIdx + offset) % keys.length);

  for (const keyIdx of orderedIndices) {
    const key = keys[keyIdx];
    const keyBucket = `gemini:key:${keyIdx}`;
    if (isCoolingDown(keyBucket)) continue;

    const ai = getGeminiClient(key);

    for (const model of models) {
      const modelBucket = `gemini:model:${model}`;
      if (isCoolingDown(modelBucket)) continue;

      const t0 = Date.now();
      try {
        const useFast = fastMode && !model.includes('gemma');
        let result;
        try {
          result = await Promise.race([
            ai.models.generateContent({
              model,
              contents,
              ...(useFast ? { config: { thinkingConfig: { thinkingLevel: 'LOW' } } } : {}),
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('Gemini timeout')), DEFAULT_TIMEOUT_MS)),
          ]);
        } catch (innerErr) {
          const innerMsg = String(innerErr?.message || '').toLowerCase();
          if (useFast && (innerMsg.includes('thinking') || innerMsg.includes('invalid_argument') || innerMsg.includes('400'))) {
            result = await Promise.race([
              ai.models.generateContent({ model, contents }),
              new Promise((_, rej) => setTimeout(() => rej(new Error('Gemini timeout')), DEFAULT_TIMEOUT_MS)),
            ]);
          } else {
            throw innerErr;
          }
        }

        const text = String(result?.text || '').trim();
        if (!text) throw new Error('Gemini returned empty response');

        const latencyMs = Date.now() - t0;
        recordStat('gemini', true, model, latencyMs);
        return { text, provider: 'gemini', model, latencyMs };
      } catch (err) {
        lastError = err;
        const { scope, durationMs, reason } = classifyFailureCooldown(null, err?.message);
        recordStat('gemini', false, model, Date.now() - t0, reason);

        if (scope === 'key') {
          setCooldown(keyBucket, durationMs, reason);
          break;
        }
        if (scope === 'model') {
          setCooldown(modelBucket, durationMs, reason);
        }
      }
    }
  }

  if (lastError) {
    console.warn(`⚠️ All active Gemini keys/models failed (${String(lastError.message).slice(0, 100)}). Failing over...`);
  }
  return null;
}

/**
 * Attempt Gemini streaming across rotated keys and available models, ensuring first valid chunk before yielding.
 */
async function* tryGeminiStream({ contents, fastMode = true }) {
  const keys = getGeminiKeys();
  if (keys.length === 0) return false;

  const models = getGeminiModels();
  const startIdx = geminiKeyCursor;
  geminiKeyCursor = (geminiKeyCursor + 1) % keys.length;
  const orderedIndices = keys.map((_, offset) => (startIdx + offset) % keys.length);

  for (const keyIdx of orderedIndices) {
    const key = keys[keyIdx];
    const keyBucket = `gemini:key:${keyIdx}`;
    if (isCoolingDown(keyBucket)) continue;

    const ai = getGeminiClient(key);

    for (const model of models) {
      const modelBucket = `gemini:model:${model}`;
      if (isCoolingDown(modelBucket)) continue;

      const t0 = Date.now();
      let emittedAny = false;
      try {
        const useFast = fastMode && !model.includes('gemma');
        let stream;
        try {
          stream = await Promise.race([
            ai.models.generateContentStream({
              model,
              contents,
              ...(useFast ? { config: { thinkingConfig: { thinkingLevel: 'LOW' } } } : {}),
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('Gemini stream timeout')), STREAM_FIRST_CHUNK_TIMEOUT_MS)),
          ]);
        } catch (innerErr) {
          const innerMsg = String(innerErr?.message || '').toLowerCase();
          if (useFast && (innerMsg.includes('thinking') || innerMsg.includes('invalid_argument') || innerMsg.includes('400'))) {
            stream = await Promise.race([
              ai.models.generateContentStream({ model, contents }),
              new Promise((_, rej) => setTimeout(() => rej(new Error('Gemini stream timeout')), STREAM_FIRST_CHUNK_TIMEOUT_MS)),
            ]);
          } else {
            throw innerErr;
          }
        }

        for await (const chunk of stream) {
          const piece = chunk?.text || '';
          if (!piece) continue;
          emittedAny = true;
          yield piece;
        }

        if (emittedAny) {
          recordStat('gemini', true, model, Date.now() - t0);
          return true;
        }
        throw new Error('Gemini stream ended with empty output');
      } catch (err) {
        const { scope, durationMs, reason } = classifyFailureCooldown(null, err?.message);
        recordStat('gemini', false, model, Date.now() - t0, reason);
        if (emittedAny) {
          throw err;
        }
        if (scope === 'key') {
          setCooldown(keyBucket, durationMs, reason);
          break;
        }
        if (scope === 'model') {
          setCooldown(modelBucket, durationMs, reason);
        }
      }
    }
  }
  return false;
}

/**
 * Call an OpenAI-compatible or Cohere v2 endpoint in non-streaming mode.
 */
async function callFallbackProvider(provider, { prompt, parsedDoc, maxTokens = 4096, temperature = 0.4 }) {
  if (provider.type === 'openai') {
    const messages = buildOpenAIMessages(prompt, parsedDoc, provider.supportsVision);
    if (!messages) return null;

    for (let kIdx = 0; kIdx < provider.keys.length; kIdx += 1) {
      const key = provider.keys[kIdx];
      const keyBucket = `${provider.id}:key:${kIdx}`;
      if (isCoolingDown(keyBucket)) continue;

      for (const model of provider.models) {
        const modelBucket = `${provider.id}:model:${model}`;
        if (isCoolingDown(modelBucket)) continue;

        const t0 = Date.now();
        try {
          const payload = {
            model,
            messages,
            max_tokens: maxTokens,
            temperature,
          };
          if (provider.id === 'groq' && model.includes('gpt-oss')) {
            payload.reasoning_effort = 'low';
          }

          const res = await fetch(provider.endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
              ...(provider.headers || {}),
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
          });

          const rawBody = await res.text();
          if (!res.ok) {
            const { scope, durationMs, reason } = classifyFailureCooldown(res.status, rawBody);
            recordStat(provider.id, false, model, Date.now() - t0, reason);
            if (scope === 'key') {
              setCooldown(keyBucket, durationMs, reason);
              break;
            }
            if (scope === 'model') {
              setCooldown(modelBucket, durationMs, reason);
              continue;
            }
            continue;
          }

          const json = JSON.parse(rawBody);
          const content = stripThinkingTags(json?.choices?.[0]?.message?.content || '');
          if (!content) throw new Error(`${provider.label} returned empty content`);

          const latencyMs = Date.now() - t0;
          recordStat(provider.id, true, model, latencyMs);
          return { text: content, provider: provider.id, model, latencyMs };
        } catch (err) {
          const { scope, durationMs, reason } = classifyFailureCooldown(null, err?.message);
          recordStat(provider.id, false, model, Date.now() - t0, reason);
          if (scope === 'key') {
            setCooldown(keyBucket, durationMs, reason);
            break;
          }
        }
      }
    }
    return null;
  }

  if (provider.type === 'cohere') {
    if (parsedDoc?.inlinePart) return null;

    for (let kIdx = 0; kIdx < provider.keys.length; kIdx += 1) {
      const key = provider.keys[kIdx];
      const keyBucket = `${provider.id}:key:${kIdx}`;
      if (isCoolingDown(keyBucket)) continue;

      for (const model of provider.models) {
        const modelBucket = `${provider.id}:model:${model}`;
        if (isCoolingDown(modelBucket)) continue;

        const t0 = Date.now();
        try {
          const res = await fetch(provider.endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
            },
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: prompt }],
              max_tokens: maxTokens,
              temperature,
            }),
            signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
          });
          const rawBody = await res.text();
          if (!res.ok) {
            const { scope, durationMs, reason } = classifyFailureCooldown(res.status, rawBody);
            recordStat(provider.id, false, model, Date.now() - t0, reason);
            if (scope === 'key') {
              setCooldown(keyBucket, durationMs, reason);
              break;
            }
            if (scope === 'model') {
              setCooldown(modelBucket, durationMs, reason);
              continue;
            }
            continue;
          }
          const json = JSON.parse(rawBody);
          const content = String(json?.message?.content?.[0]?.text || '').trim();
          if (!content) throw new Error('Cohere returned empty content');
          const latencyMs = Date.now() - t0;
          recordStat(provider.id, true, model, latencyMs);
          return { text: content, provider: provider.id, model, latencyMs };
        } catch (err) {
          recordStat(provider.id, false, model, Date.now() - t0, err?.message);
        }
      }
    }
  }

  return null;
}

/**
 * Stream text from an OpenAI-compatible or Cohere v2 provider, stripping <think> tags inline.
 */
async function* streamFallbackProvider(provider, { prompt, parsedDoc, maxTokens = 4096, temperature = 0.5 }) {
  if (provider.type === 'openai') {
    const messages = buildOpenAIMessages(prompt, parsedDoc, provider.supportsVision);
    if (!messages) return false;

    for (let kIdx = 0; kIdx < provider.keys.length; kIdx += 1) {
      const key = provider.keys[kIdx];
      const keyBucket = `${provider.id}:key:${kIdx}`;
      if (isCoolingDown(keyBucket)) continue;

      for (const model of provider.models) {
        const modelBucket = `${provider.id}:model:${model}`;
        if (isCoolingDown(modelBucket)) continue;

        const t0 = Date.now();
        let emittedAny = false;
        let inThinkBlock = false;
        let tagBuffer = '';

        try {
          const payload = {
            model,
            messages,
            max_tokens: maxTokens,
            temperature,
            stream: true,
          };
          if (provider.id === 'groq' && model.includes('gpt-oss')) {
            payload.reasoning_effort = 'low';
          }

          const res = await fetch(provider.endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
              ...(provider.headers || {}),
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(STREAM_FIRST_CHUNK_TIMEOUT_MS),
          });

          if (!res.ok || !res.body) {
            const rawBody = await res.text().catch(() => '');
            const { scope, durationMs, reason } = classifyFailureCooldown(res.status, rawBody);
            recordStat(provider.id, false, model, Date.now() - t0, reason);
            if (scope === 'key') {
              setCooldown(keyBucket, durationMs, reason);
              break;
            }
            if (scope === 'model') {
              setCooldown(modelBucket, durationMs, reason);
              continue;
            }
            continue;
          }

          for await (const frame of parseSSEStream(res.body)) {
            if (!frame.data || frame.data === '[DONE]') continue;
            let parsed;
            try {
              parsed = JSON.parse(frame.data);
            } catch (_) {
              continue;
            }
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (!delta) continue;

            // Filter inline <think>...</think> blocks cleanly if an open reasoning model outputs them
            tagBuffer += delta;
            while (tagBuffer.length > 0) {
              if (inThinkBlock) {
                const closeIdx = tagBuffer.indexOf('</think>');
                if (closeIdx === -1) {
                  tagBuffer = tagBuffer.slice(-8);
                  break;
                }
                tagBuffer = tagBuffer.slice(closeIdx + 8).replace(/^\s+/, '');
                inThinkBlock = false;
              } else {
                const openIdx = tagBuffer.indexOf('<think>');
                if (openIdx !== -1) {
                  const before = tagBuffer.slice(0, openIdx);
                  if (before) {
                    emittedAny = true;
                    yield before;
                  }
                  tagBuffer = tagBuffer.slice(openIdx + 7);
                  inThinkBlock = true;
                } else {
                  const safeLen = Math.max(0, tagBuffer.length - 7);
                  if (safeLen > 0) {
                    const out = tagBuffer.slice(0, safeLen);
                    tagBuffer = tagBuffer.slice(safeLen);
                    emittedAny = true;
                    yield out;
                  }
                  break;
                }
              }
            }
          }

          if (!inThinkBlock && tagBuffer) {
            emittedAny = true;
            yield tagBuffer;
          }

          if (emittedAny) {
            recordStat(provider.id, true, model, Date.now() - t0);
            return true;
          }
        } catch (err) {
          const { scope, durationMs, reason } = classifyFailureCooldown(null, err?.message);
          recordStat(provider.id, false, model, Date.now() - t0, reason);
          if (emittedAny) throw err;
          if (scope === 'key') {
            setCooldown(keyBucket, durationMs, reason);
            break;
          }
        }
      }
    }
    return false;
  }

  if (provider.type === 'cohere') {
    if (parsedDoc?.inlinePart) return false;

    for (let kIdx = 0; kIdx < provider.keys.length; kIdx += 1) {
      const key = provider.keys[kIdx];
      const keyBucket = `${provider.id}:key:${kIdx}`;
      if (isCoolingDown(keyBucket)) continue;

      for (const model of provider.models) {
        const modelBucket = `${provider.id}:model:${model}`;
        if (isCoolingDown(modelBucket)) continue;

        const t0 = Date.now();
        let emittedAny = false;
        try {
          const res = await fetch(provider.endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
            },
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: prompt }],
              max_tokens: maxTokens,
              temperature,
              stream: true,
            }),
            signal: AbortSignal.timeout(STREAM_FIRST_CHUNK_TIMEOUT_MS),
          });

          if (!res.ok || !res.body) {
            const rawBody = await res.text().catch(() => '');
            const { scope, durationMs, reason } = classifyFailureCooldown(res.status, rawBody);
            recordStat(provider.id, false, model, Date.now() - t0, reason);
            if (scope === 'key') {
              setCooldown(keyBucket, durationMs, reason);
              break;
            }
            if (scope === 'model') {
              setCooldown(modelBucket, durationMs, reason);
              continue;
            }
            continue;
          }

          for await (const frame of parseSSEStream(res.body)) {
            if (!frame.data || frame.data === '[DONE]') continue;
            let parsed;
            try {
              parsed = JSON.parse(frame.data);
            } catch (_) {
              continue;
            }
            if (parsed?.type === 'content-delta') {
              const piece = parsed?.delta?.message?.content?.text || '';
              if (piece) {
                emittedAny = true;
                yield piece;
              }
            }
          }

          if (emittedAny) {
            recordStat(provider.id, true, model, Date.now() - t0);
            return true;
          }
        } catch (err) {
          recordStat(provider.id, false, model, Date.now() - t0, err?.message);
          if (emittedAny) throw err;
        }
      }
    }
  }

  return false;
}

/**
 * Build deterministic SHA-256 cache key for repeated non-file AI prompts.
 */
function buildPromptCacheKey(prompt, fastMode, maxTokens) {
  const normalized = String(prompt || '').replace(/\s+/g, ' ').trim();
  return `ai:${crypto
    .createHash('sha256')
    .update(`${fastMode ? '1' : '0'}:${maxTokens}:${normalized}`)
    .digest('hex')}`;
}

/**
 * Primary non-streaming AI generation entrypoint with Cache + Concurrency Queue + Gemini Rotation + Multi-Provider Failover.
 */
async function generateAIResponse({
  prompt,
  parsedDoc = null,
  fastMode = false,
  maxTokens = 4096,
  temperature = 0.4,
  noCache = false,
  cacheTtl = 180,
}) {
  const canUseCache = !noCache && !parsedDoc;
  const cacheKey = canUseCache ? buildPromptCacheKey(prompt, fastMode, maxTokens) : null;
  if (cacheKey) {
    const cached = aiResponseCache.get(cacheKey);
    if (cached) {
      return { ...cached, fromCache: true, latencyMs: 1 };
    }
  }

  const result = await aiQueue.add(async () => {
    const contents = buildGeminiContents(prompt, parsedDoc);

    const geminiResult = await tryGeminiGenerate({ contents, fastMode });
    if (geminiResult) return geminiResult;

    if (parsedDoc?.kind === 'pdf_scan') {
      throw new Error('Các máy chủ đọc PDF scan đang quá tải tạm thời. Vui lòng thử lại sau ít phút hoặc tải lên tệp PDF dạng văn bản/ảnh chụp.');
    }

    const fallbacks = getFallbackProviders();
    for (const provider of fallbacks) {
      const res = await callFallbackProvider(provider, { prompt, parsedDoc, maxTokens, temperature });
      if (res) {
        console.log(`✅ AI failover succeeded via ${provider.label} (${res.model}) in ${res.latencyMs}ms`);
        return res;
      }
    }

    throw new Error('Tất cả nguồn AI khả dụng hiện đang bận hoặc hết hạn mức. Vui lòng thử lại sau giây lát.');
  });

  if (cacheKey && result?.text) {
    aiResponseCache.set(cacheKey, result, cacheTtl);
  }
  return result;
}

/**
 * Primary streaming AI generation entrypoint yielding clean text chunks across all providers.
 */
async function* streamAIResponse({ prompt, parsedDoc = null, fastMode = true, maxTokens = 4096, temperature = 0.5 }) {
  const contents = buildGeminiContents(prompt, parsedDoc);
  const meta = { provider: 'gemini', model: null };

  const geminiGen = tryGeminiStream({ contents, fastMode });
  let geminiSucceeded = false;
  while (true) {
    const { value, done } = await geminiGen.next();
    if (done) {
      geminiSucceeded = Boolean(value);
      break;
    }
    yield { text: value, meta };
  }
  if (geminiSucceeded) return;

  if (parsedDoc?.kind === 'pdf_scan') {
    throw new Error('Các máy chủ đọc PDF scan đang quá tải tạm thời. Vui lòng thử lại sau ít phút hoặc tải ảnh chụp từng trang.');
  }

  const fallbacks = getFallbackProviders();
  for (const provider of fallbacks) {
    const fbGen = streamFallbackProvider(provider, { prompt, parsedDoc, maxTokens, temperature });
    let fbSucceeded = false;
    meta.provider = provider.id;
    meta.model = provider.models[0];

    while (true) {
      const { value, done } = await fbGen.next();
      if (done) {
        fbSucceeded = Boolean(value);
        break;
      }
      yield { text: value, meta };
    }
    if (fbSucceeded) {
      console.log(`✅ AI SSE stream failover succeeded via ${provider.label}`);
      return;
    }
  }

  throw new Error('Không thể nhận phản hồi từ bất kỳ nguồn AI nào lúc này. Vui lòng thử lại sau.');
}

/**
 * Safe telemetry summary of configured AI keys and live cooldown state (never exposes secret values).
 */
function getPoolStatus() {
  const geminiKeys = getGeminiKeys();
  const geminiKeyStates = geminiKeys.map((_, idx) => {
    const cd = cooldowns.get(`gemini:key:${idx}`);
    const activeCd = cd && Date.now() < cd.until;
    return {
      slot: idx + 1,
      status: activeCd ? 'COOLDOWN' : 'READY',
      cooldownRemainingSec: activeCd ? Math.ceil((cd.until - Date.now()) / 1000) : 0,
    };
  });

  const geminiModels = getGeminiModels().map((model) => {
    const cd = cooldowns.get(`gemini:model:${model}`);
    const activeCd = cd && Date.now() < cd.until;
    return {
      model,
      status: activeCd ? 'COOLDOWN' : 'READY',
      cooldownRemainingSec: activeCd ? Math.ceil((cd.until - Date.now()) / 1000) : 0,
      reason: activeCd ? cd.reason : null,
    };
  });

  const fallbacks = getFallbackProviders().map((p) => {
    const keyStates = p.keys.map((_, idx) => {
      const cd = cooldowns.get(`${p.id}:key:${idx}`);
      const activeCd = cd && Date.now() < cd.until;
      return {
        slot: idx + 1,
        status: activeCd ? 'COOLDOWN' : 'READY',
        cooldownRemainingSec: activeCd ? Math.ceil((cd.until - Date.now()) / 1000) : 0,
        reason: activeCd ? cd.reason : null,
      };
    });
    return {
      id: p.id,
      label: p.label,
      supportsVision: p.supportsVision,
      models: p.models,
      keysConfigured: p.keys.length,
      keyStates,
      stats: providerStats.get(p.id) || null,
    };
  });

  const voyageKeys = collectKeys({
    singleNames: ['VOYAGE_API_KEY'],
    csvNames: ['VOYAGE_API_KEYS'],
    indexedPrefix: 'VOYAGE_API_KEY',
  });

  return {
    gemini: {
      keysConfigured: geminiKeys.length,
      keyStates: geminiKeyStates,
      models: geminiModels,
      stats: providerStats.get('gemini') || null,
    },
    fallbacks,
    embeddings: {
      provider: 'voyage',
      keysConfigured: voyageKeys.length,
      model: (process.env.VOYAGE_MODEL || 'voyage-3-large').trim(),
    },
    timestamp: new Date().toISOString(),
  };
}

module.exports = {
  generateAIResponse,
  streamAIResponse,
  getPoolStatus,
  collectKeys,
};
