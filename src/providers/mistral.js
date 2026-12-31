'use strict';

/**
 * Mistral API provider.
 * Proxies to https://api.mistral.ai/v1 (OpenAI-compatible).
 *
 * Config (env):
 *   MISTRAL_API_KEY  – required for completions
 *   MISTRAL_BASE_URL – default: https://api.mistral.ai/v1
 */

const CONFIG = {
  apiKey: process.env.MISTRAL_API_KEY || '',
  baseUrl: (process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai/v1').replace(/\/+$/, ''),
};

// Fallback model list when the API is unreachable or no key is set.
const FALLBACK_MODELS = [
  'mistral-large-latest',
  'mistral-medium-latest',
  'mistral-small-latest',
  'codestral-latest',
  'ministral-8b-latest',
  'open-mistral-nemo',
];

async function listModels() {
  if (!CONFIG.apiKey) return FALLBACK_MODELS;
  try {
    const res = await fetch(`${CONFIG.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${CONFIG.apiKey}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return FALLBACK_MODELS;
    const data = await res.json();
    const ids = (data.data || []).map((m) => m.id).filter(Boolean);
    return ids.length ? ids : FALLBACK_MODELS;
  } catch {
    return FALLBACK_MODELS;
  }
}

function requireKey() {
  if (!CONFIG.apiKey) {
    throw new Error('MISTRAL_API_KEY is not set. Get one at https://console.mistral.ai/');
  }
}

module.exports = {
  name: 'mistral',
  listModels,

  /**
   * Mistral's API is already OpenAI-compatible — pass the original
   * request body through with our API key injected.
   */
  async complete({ body }) {
    requireKey();
    const res = await fetch(`${CONFIG.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${CONFIG.apiKey}`,
      },
      body: JSON.stringify({ ...body, stream: false }),
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Mistral API ${res.status}: ${errText}`);
    }
    const data = await res.json();
    return {
      text: data.choices?.[0]?.message?.content || '',
      threadId: null,
      usage: data.usage || null,
      model: data.model || body.model,
      raw: data,
    };
  },

  async streamComplete({ body, onDelta }) {
    requireKey();
    const res = await fetch(`${CONFIG.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${CONFIG.apiKey}`,
      },
      body: JSON.stringify({ ...body, stream: true }),
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Mistral API ${res.status}: ${errText}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let model = body.model;
    let usage = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const chunk = JSON.parse(payload);
          if (chunk.model) model = chunk.model;
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            fullText += delta;
            onDelta(delta);
          }
          if (chunk.usage) usage = chunk.usage;
        } catch { /* skip malformed */ }
      }
    }

    return { text: fullText, threadId: null, usage, model };
  },
};
