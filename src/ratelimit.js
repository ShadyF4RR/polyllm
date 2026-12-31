'use strict';

/**
 * Rate limiting — token bucket algorithm.
 *
 * Config (env):
 *   POLYLLM_RATE_LIMIT       – max requests per window (default: 0 = disabled)
 *   POLYLLM_RATE_WINDOW_MS   – window size in ms (default: 60000 = 1 minute)
 *   POLYLLM_RATE_BURST       – burst allowance above the limit (default: same as limit)
 *
 * Each client (identified by API key or IP) gets their own bucket.
 */

const CONFIG = {
  maxRequests: parseInt(process.env.POLYLLM_RATE_LIMIT || '0', 10),
  windowMs: parseInt(process.env.POLYLLM_RATE_WINDOW_MS || '60000', 10),
  burst: parseInt(process.env.POLYLLM_RATE_BURST || process.env.POLYLLM_RATE_LIMIT || '0', 10),
};

// clientId -> { tokens, lastRefill }
const buckets = new Map();

function getBucket(clientId) {
  let bucket = buckets.get(clientId);
  if (!bucket) {
    bucket = { tokens: CONFIG.burst, lastRefill: Date.now() };
    buckets.set(clientId, bucket);
  }
  return bucket;
}

/**
 * Check if a request is allowed. Returns { allowed, retryAfterMs, remaining }.
 */
function check(clientId) {
  if (CONFIG.maxRequests <= 0) {
    return { allowed: true, retryAfterMs: 0, remaining: -1 };
  }

  const bucket = getBucket(clientId);
  const now = Date.now();

  // Refill tokens based on elapsed time.
  const elapsed = now - bucket.lastRefill;
  const refill = (elapsed / CONFIG.windowMs) * CONFIG.maxRequests;
  bucket.tokens = Math.min(CONFIG.burst, bucket.tokens + refill);
  bucket.lastRefill = now;

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return {
      allowed: true,
      retryAfterMs: 0,
      remaining: Math.floor(bucket.tokens),
    };
  }

  // Calculate when the next token will be available.
  const tokensNeeded = 1 - bucket.tokens;
  const retryAfterMs = Math.ceil((tokensNeeded / CONFIG.maxRequests) * CONFIG.windowMs);

  return {
    allowed: false,
    retryAfterMs,
    remaining: 0,
  };
}

/** Reset all buckets (useful for testing). */
function reset() {
  buckets.clear();
}

/** Get current state for a client (for debugging/monitoring). */
function getState(clientId) {
  const bucket = buckets.get(clientId);
  if (!bucket) return null;
  return { tokens: bucket.tokens, lastRefill: bucket.lastRefill };
}

module.exports = {
  check,
  reset,
  getState,
  isEnabled: () => CONFIG.maxRequests > 0,
  config: CONFIG,
};
