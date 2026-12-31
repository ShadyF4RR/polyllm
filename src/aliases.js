'use strict';

/**
 * Model alias resolution.
 * Maps friendly names to actual provider model IDs.
 *
 * Config (env):
 *   POLYLLM_ALIASES – JSON object mapping alias → model ID
 *     e.g. '{"fast":"claude-haiku-4-5-20251001","smart":"gpt-6.3-astra"}'
 *   POLYLLM_ALIASES_FILE – path to a JSON file with the same format
 *
 * Aliases are resolved before provider detection, so an alias can point
 * to any provider's model.
 */

let aliases = {};

function loadAliases() {
  // Load from file first (lower priority).
  const filePath = process.env.POLYLLM_ALIASES_FILE;
  if (filePath) {
    try {
      const fs = require('fs');
      aliases = { ...aliases, ...JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    } catch (err) {
      console.error(`Failed to load aliases from ${filePath}: ${err.message}`);
    }
  }

  // Load from env var (higher priority, overrides file).
  const envAliases = process.env.POLYLLM_ALIASES;
  if (envAliases) {
    try {
      aliases = { ...aliases, ...JSON.parse(envAliases) };
    } catch (err) {
      console.error(`Failed to parse POLYLLM_ALIASES: ${err.message}`);
    }
  }
}

// Load on module init.
loadAliases();

/**
 * Resolve a model name through the alias table.
 * Returns the original name if no alias matches.
 * Supports chained aliases (alias → alias → model).
 */
function resolveAlias(model) {
  if (!model) return model;
  let resolved = model;
  let depth = 0;
  const seen = new Set();
  while (aliases[resolved] && depth < 10 && !seen.has(resolved)) {
    seen.add(resolved);
    resolved = aliases[resolved];
    depth++;
  }
  return resolved;
}

/** Check if a name is an alias. */
function isAlias(name) {
  return !!aliases[name];
}

/** Get all configured aliases. */
function listAliases() {
  return { ...aliases };
}

/** Reload aliases from env/file (useful for testing). */
function reload() {
  aliases = {};
  loadAliases();
}

module.exports = { resolveAlias, isAlias, listAliases, reload };
