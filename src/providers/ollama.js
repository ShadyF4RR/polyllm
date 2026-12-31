'use strict';

/**
 * Ollama provider (local models).
 * Proxies to the Ollama OpenAI-compatible endpoint at /v1.
 *
 * Config (env):
 *   OLLAMA_BASE_URL – default: http://localhost:11434/v1
 */

const CONFIG = {
  baseUrl: (process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1').replace(/\/+$/, ''),
  nativeUrl: (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, '').replace(/\/v1$/, ''),
};

async function listModels() {
  try {
    const res = await fetch(`${CONFIG.nativeUrl}/api/tags`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.models || []).map((m) => m.name).filter(Boolean);
  } catch {
    return [];
  }
}

module.exports = {
  name: 'ollama',
  listModels,

  async complete({ body }) {
    const res = await fetch(`${CONFIG.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, stream: false }),
      signal: AbortSignal.timeout(300000),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Ollama API ${res.status}: ${errText}`);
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
    const res = await fetch(`${CONFIG.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, stream: true }),
      signal: AbortSignal.timeout(300000),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Ollama API ${res.status}: ${errText}`);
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
