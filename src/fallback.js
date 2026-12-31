'use strict';

/**
 * Fallback chains — automatically retry with backup providers on failure.
 *
 * Config (env):
 *   POLYLLM_FALLBACK – JSON object mapping provider → array of fallbacks
 *
 * Simple format (uses provider's default model):
 *   '{"claude":["codex","mistral"],"codex":["mistral"]}'
 *
 * Detailed format (explicit model per fallback):
 *   '{"claude":[{"provider":"codex","model":"gpt-6.3-astra"},{"provider":"mistral","model":"mistral-large-latest"}]}'
 *
 * When a request to provider X fails, each fallback is tried in order
 * until one succeeds or the chain is exhausted.
 */

let fallbackConfig = {};

function loadFallback() {
  const env = process.env.POLYLLM_FALLBACK;
  if (!env) return;
  try {
    fallbackConfig = JSON.parse(env);
  } catch (err) {
    console.error(`Failed to parse POLYLLM_FALLBACK: ${err.message}`);
  }
}

// Load on module init.
loadFallback();

/**
 * Get the fallback chain for a provider.
 * Returns an array of { provider, model? } objects.
 */
function getChain(providerName) {
  const chain = fallbackConfig[providerName];
  if (!chain || !Array.isArray(chain)) return [];

  return chain.map((entry) => {
    if (typeof entry === 'string') {
      return { provider: entry, model: null };
    }
    return { provider: entry.provider, model: entry.model || null };
  });
}

/** Check if a provider has any fallbacks configured. */
function hasFallback(providerName) {
  return getChain(providerName).length > 0;
}

/** Get all configured fallback chains (for display). */
function listChains() {
  return { ...fallbackConfig };
}

/** Reload config (useful for testing). */
function reload() {
  fallbackConfig = {};
  loadFallback();
}

module.exports = { getChain, hasFallback, listChains, reload };
