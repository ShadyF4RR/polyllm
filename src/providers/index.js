'use strict';

const codex = require('./codex');
const claude = require('./claude');
const mistral = require('./mistral');
const ollama = require('./ollama');

const PROVIDERS = {
  codex,
  claude,
  mistral,
  ollama,
};

/**
 * Auto-detect which provider should handle a model name.
 * Falls back to codex for unknown names.
 */
function detectProvider(model) {
  if (!model) return 'codex';
  const m = model.toLowerCase();

  if (m.startsWith('claude-') || m === 'haiku' || m === 'sonnet' || m === 'opus') {
    return 'claude';
  }
  if (
    m.startsWith('mistral-') ||
    m.startsWith('codestral-') ||
    m.startsWith('ministral-') ||
    m.startsWith('open-mistral-') ||
    m.startsWith('pixtral-')
  ) {
    return 'mistral';
  }
  // Ollama model names are highly variable; check common local model patterns.
  if (
    m.startsWith('llama') ||
    m.startsWith('qwen') ||
    m.startsWith('deepseek') ||
    m.startsWith('phi') ||
    m.startsWith('gemma') ||
    m.startsWith('mistral') || // bare "mistral" (ollama naming)
    m.includes(':') // ollama tag format e.g. "llama3:8b"
  ) {
    return 'ollama';
  }
  // gpt-*, o1*, o3*, o4-*, codex-* → codex (default)
  return 'codex';
}

/**
 * Resolve the provider for a request.
 * Explicit header override wins, then auto-detection from model name.
 */
function resolveProvider(model, explicitProvider) {
  if (explicitProvider && PROVIDERS[explicitProvider]) {
    return { name: explicitProvider, provider: PROVIDERS[explicitProvider] };
  }
  const detected = detectProvider(model);
  return { name: detected, provider: PROVIDERS[detected] };
}

/** List models from all providers, grouped by provider name. */
async function listAllModels() {
  const result = {};
  await Promise.allSettled(
    Object.entries(PROVIDERS).map(async ([name, provider]) => {
      try {
        result[name] = await provider.listModels();
      } catch {
        result[name] = [];
      }
    })
  );
  return result;
}

module.exports = { PROVIDERS, detectProvider, resolveProvider, listAllModels };
